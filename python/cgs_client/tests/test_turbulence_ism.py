"""Unit tests for cgs_client.turbulence_ism (supersonic ISM/CGM turbulence)."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import turbulence_ism
from cgs_client.turbulence_ism import (
    AU_CM,
    B_FORCING_COMPRESSIVE,
    B_FORCING_MIXED_DEFAULT,
    B_FORCING_SOLENOIDAL,
    BURGERS_EXPONENT,
    JULIAN_YEAR_S,
    KM_CM,
    KOLMOGOROV_EXPONENT,
    LARSON81_COEFF_KMS,
    LARSON81_EXPONENT,
    MYR_S,
    PC_CM,
    PC_PER_KMS_IN_MYR,
    alfvenic_mach_number,
    eddy_turnover_time_myr,
    kolmogorov_cascade_velocity_kms,
    larson81_linewidth_kms,
    lognormal_density_variance,
    lognormal_volume_pdf,
    sonic_mach_number,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_module_all_exports_present() -> None:
    for name in turbulence_ism.__all__:
        assert hasattr(turbulence_ism, name)


def test_physical_constants_consistency() -> None:
    assert AU_CM == 1.495_978_707e13
    assert PC_CM == pytest.approx((648_000.0 / math.pi) * AU_CM, rel=1e-15)
    assert KM_CM == 1.0e5
    assert JULIAN_YEAR_S == 365.25 * 86_400.0
    assert MYR_S == 1.0e6 * JULIAN_YEAR_S
    assert PC_PER_KMS_IN_MYR == pytest.approx(0.9777922216807891, rel=1e-12)
    assert B_FORCING_SOLENOIDAL == pytest.approx(1.0 / 3.0, rel=1e-15)
    assert B_FORCING_MIXED_DEFAULT == 0.4
    assert B_FORCING_COMPRESSIVE == 1.0
    assert KOLMOGOROV_EXPONENT == pytest.approx(1.0 / 3.0, rel=1e-15)
    assert BURGERS_EXPONENT == 0.5
    assert LARSON81_COEFF_KMS == 1.10
    assert LARSON81_EXPONENT == 0.38


# ---------------------------------------------------------------------------
# Sonic and Alfvenic Mach numbers
# ---------------------------------------------------------------------------


def test_sonic_mach_number_regimes_and_scaling() -> None:
    assert sonic_mach_number(0.0, 0.2) == 0.0
    # Cold molecular cloud: v_turb = 2.0 km/s, c_s = 0.2 km/s -> M_s = 10
    m_s = sonic_mach_number(2.0, 0.2)
    assert m_s == pytest.approx(10.0, rel=1e-15)
    assert isinstance(m_s, float)
    # Transonic and subsonic
    assert sonic_mach_number(10.0, 10.0) == pytest.approx(1.0, rel=1e-15)
    assert sonic_mach_number(3.0, 15.0) == pytest.approx(0.2, rel=1e-15)
    # Integer inputs accepted
    assert sonic_mach_number(6, 2) == pytest.approx(3.0, rel=1e-15)


def test_alfvenic_mach_number_regimes_and_scaling() -> None:
    assert alfvenic_mach_number(0.0, 1.5) == 0.0
    # Super-Alfvenic vs sub-Alfvenic
    assert alfvenic_mach_number(10.0, 2.5) == pytest.approx(4.0, rel=1e-15)
    assert alfvenic_mach_number(1.0, 5.0) == pytest.approx(0.2, rel=1e-15)
    assert alfvenic_mach_number(5, 5) == pytest.approx(1.0, rel=1e-15)


# ---------------------------------------------------------------------------
# Padoan-Nordlund-Jones (1997) / Molina et al. (2012) log-density variance
# ---------------------------------------------------------------------------


def test_lognormal_density_variance_zero_mach_and_hydro_limit() -> None:
    assert lognormal_density_variance(0.0) == 0.0
    assert lognormal_density_variance(0.0, b_forcing=B_FORCING_COMPRESSIVE) == 0.0
    assert lognormal_density_variance(0.0, beta_plasma=0.5) == 0.0

    # Hydrodynamic limit: sigma_s^2 = ln(1 + b^2 * M_s^2)
    m_s = 5.0
    var_default = lognormal_density_variance(m_s)
    expected = math.log(1.0 + (0.4**2) * (m_s**2))
    assert var_default == pytest.approx(expected, rel=1e-15)

    # Small Mach precision via log1p: sigma_s^2 ~ b^2 * M_s^2
    m_tiny = 1.0e-8
    var_tiny = lognormal_density_variance(m_tiny, b_forcing=0.5)
    assert var_tiny == pytest.approx((0.5 * m_tiny) ** 2, rel=1e-12)


def test_lognormal_density_variance_forcing_ordering() -> None:
    # Solenoidal (b=1/3) < mixed (b=0.4) < compressive (b=1.0)
    for m_s in (1.0, 5.0, 20.0):
        var_sol = lognormal_density_variance(m_s, b_forcing=B_FORCING_SOLENOIDAL)
        var_mix = lognormal_density_variance(m_s, b_forcing=B_FORCING_MIXED_DEFAULT)
        var_comp = lognormal_density_variance(m_s, b_forcing=B_FORCING_COMPRESSIVE)
        assert 0.0 < var_sol < var_mix < var_comp
        assert var_sol == pytest.approx(math.log1p(((1.0 / 3.0) * m_s) ** 2), rel=1e-15)
        assert var_comp == pytest.approx(math.log1p(m_s * m_s), rel=1e-15)


def test_lognormal_density_variance_magnetic_suppression() -> None:
    m_s = 8.0
    b = 0.4
    var_hydro = lognormal_density_variance(m_s, b_forcing=b, beta_plasma=None)

    betas = (1.0e-3, 0.1, 1.0, 10.0, 1.0e3, 1.0e12)
    prev = 0.0
    for beta in betas:
        var_mhd = lognormal_density_variance(m_s, b_forcing=b, beta_plasma=beta)
        expected = math.log1p((b * m_s) ** 2 * (beta / (beta + 1.0)))
        assert var_mhd == pytest.approx(expected, rel=1e-14)
        assert prev < var_mhd < var_hydro
        prev = var_mhd

    # Exact beta = 1 factor is 1/2
    var_beta1 = lognormal_density_variance(m_s, b_forcing=b, beta_plasma=1.0)
    assert var_beta1 == pytest.approx(math.log1p(0.5 * (b * m_s) ** 2), rel=1e-15)

    # Very large beta recovers hydrodynamic limit cleanly without overflow
    assert lognormal_density_variance(m_s, b_forcing=b, beta_plasma=1.0e300) == pytest.approx(
        var_hydro, rel=1e-15
    )


# ---------------------------------------------------------------------------
# Mass-conserving volume-weighted log-density PDF p_V(s)
# ---------------------------------------------------------------------------


def test_lognormal_volume_pdf_peak_and_symmetry() -> None:
    for sigma_s in (0.25, 1.0, 1.8):
        s0 = -0.5 * sigma_s * sigma_s
        peak = lognormal_volume_pdf(s0, sigma_s)
        expected_peak = 1.0 / (math.sqrt(2.0 * math.pi) * sigma_s)
        assert peak == pytest.approx(expected_peak, rel=1e-15)

        for delta in (0.1, 0.75, 2.5):
            left = lognormal_volume_pdf(s0 - delta, sigma_s)
            right = lognormal_volume_pdf(s0 + delta, sigma_s)
            assert left == pytest.approx(right, rel=1e-14)
            assert left < peak

    # Extreme tail underflows cleanly to 0.0 without OverflowError
    assert lognormal_volume_pdf(1.0e6, 1.0) == 0.0
    assert lognormal_volume_pdf(-1.0e6, 1.0) == 0.0


@pytest.mark.parametrize("sigma_s", [0.3, 1.0, 1.75])
def test_lognormal_volume_pdf_normalization_and_mass_conservation(sigma_s: float) -> None:
    # Midpoint quadrature over [s0 - 12*sigma_s, s0 + 12*sigma_s]
    # Note: e^s * p_V(s) is a Gaussian centered at +sigma_s^2/2 with width sigma_s,
    # so covering [-12*sigma_s + s0, +12*sigma_s + sigma_s^2/2] captures both
    # integrands to machine precision.
    s0 = -0.5 * sigma_s * sigma_s
    s_min = s0 - 12.0 * sigma_s
    s_max = 0.5 * sigma_s * sigma_s + 12.0 * sigma_s
    n_steps = 20_000
    ds = (s_max - s_min) / n_steps

    norm_integral = 0.0
    mass_integral = 0.0
    mean_integral = 0.0
    var_integral = 0.0
    for i in range(n_steps):
        s_mid = s_min + (i + 0.5) * ds
        p = lognormal_volume_pdf(s_mid, sigma_s)
        norm_integral += p * ds
        mass_integral += math.exp(s_mid) * p * ds
        mean_integral += s_mid * p * ds
        var_integral += ((s_mid - s0) ** 2) * p * ds

    assert norm_integral == pytest.approx(1.0, rel=1e-10)
    assert mass_integral == pytest.approx(1.0, rel=1e-10)
    assert mean_integral == pytest.approx(s0, rel=1e-9, abs=1e-10)
    assert var_integral == pytest.approx(sigma_s * sigma_s, rel=1e-9)


# ---------------------------------------------------------------------------
# Eddy turnover time
# ---------------------------------------------------------------------------


def test_eddy_turnover_time_myr_benchmarks_and_scaling() -> None:
    assert eddy_turnover_time_myr(0.0, 10.0) == 0.0

    # Unit benchmark: 1 pc / (1 km/s) ~ 0.97779222 Myr
    t_unit = eddy_turnover_time_myr(1.0, 1.0)
    assert t_unit == pytest.approx(PC_PER_KMS_IN_MYR, rel=1e-15)
    assert t_unit == pytest.approx(0.9777922216807891, rel=1e-12)

    # GMC benchmark: L = 10 pc, v = 5 km/s -> ~1.9556 Myr
    t_gmc = eddy_turnover_time_myr(10.0, 5.0)
    assert t_gmc == pytest.approx(2.0 * PC_PER_KMS_IN_MYR, rel=1e-15)

    # CGM halo benchmark: L = 10 kpc (10_000 pc), v = 100 km/s -> ~97.78 Myr
    t_cgm = eddy_turnover_time_myr(10_000.0, 100.0)
    assert t_cgm == pytest.approx(100.0 * PC_PER_KMS_IN_MYR, rel=1e-15)

    # Linear in L, inverse in v
    assert eddy_turnover_time_myr(20.0, 5.0) == pytest.approx(2.0 * t_gmc, rel=1e-15)
    assert eddy_turnover_time_myr(10.0, 10.0) == pytest.approx(0.5 * t_gmc, rel=1e-15)


# ---------------------------------------------------------------------------
# Kolmogorov / Burgers turbulent cascade velocity scaling
# ---------------------------------------------------------------------------


def test_kolmogorov_and_burgers_cascade_scalings() -> None:
    assert kolmogorov_cascade_velocity_kms(0.0, 100.0, 10.0) == 0.0
    assert kolmogorov_cascade_velocity_kms(10.0, 100.0, 0.0) == 0.0

    # At driving scale l = L_0, v(L_0) = v_0 for any exponent
    assert kolmogorov_cascade_velocity_kms(50.0, 50.0, 12.0) == pytest.approx(12.0, rel=1e-15)
    assert kolmogorov_cascade_velocity_kms(
        50.0, 50.0, 12.0, exponent=BURGERS_EXPONENT
    ) == pytest.approx(12.0, rel=1e-15)

    # Kolmogorov p = 1/3: l = L_0 / 8 -> v = v_0 / 2
    v_kolm = kolmogorov_cascade_velocity_kms(12.5, 100.0, 10.0)
    assert v_kolm == pytest.approx(5.0, rel=1e-15)

    # Burgers p = 1/2: l = L_0 / 4 -> v = v_0 / 2
    v_burg = kolmogorov_cascade_velocity_kms(25.0, 100.0, 10.0, exponent=BURGERS_EXPONENT)
    assert v_burg == pytest.approx(5.0, rel=1e-15)

    # For l < L_0, Burgers (p=1/2) decays faster than Kolmogorov (p=1/3)
    v_k_small = kolmogorov_cascade_velocity_kms(1.0, 100.0, 10.0, exponent=KOLMOGOROV_EXPONENT)
    v_b_small = kolmogorov_cascade_velocity_kms(1.0, 100.0, 10.0, exponent=BURGERS_EXPONENT)
    assert v_b_small < v_k_small
    assert v_b_small == pytest.approx(1.0, rel=1e-15)


# ---------------------------------------------------------------------------
# Larson (1981) GMC linewidth-size relation
# ---------------------------------------------------------------------------


def test_larson81_linewidth_benchmark() -> None:
    assert larson81_linewidth_kms(0.0) == 0.0
    assert larson81_linewidth_kms(1.0) == pytest.approx(1.10, rel=1e-15)

    v_10 = larson81_linewidth_kms(10.0)
    v_100 = larson81_linewidth_kms(100.0)
    assert v_10 == pytest.approx(1.10 * math.pow(10.0, 0.38), rel=1e-15)
    assert v_100 == pytest.approx(1.10 * math.pow(100.0, 0.38), rel=1e-15)
    assert v_100 / v_10 == pytest.approx(math.pow(10.0, 0.38), rel=1e-14)


# ---------------------------------------------------------------------------
# End-to-end GMC / CGM workflow sanity check
# ---------------------------------------------------------------------------


def test_end_to_end_gmc_turbulence_workflow() -> None:
    # 10 pc GMC with isothermal T ~ 10 K sound speed c_s = 0.2 km/s
    size_pc = 10.0
    v_turb = larson81_linewidth_kms(size_pc)
    m_s = sonic_mach_number(v_turb, 0.2)
    var_s = lognormal_density_variance(m_s, b_forcing=B_FORCING_MIXED_DEFAULT, beta_plasma=2.0)
    sigma_s = math.sqrt(var_s)
    peak_pdf = lognormal_volume_pdf(-0.5 * var_s, sigma_s)
    t_eddy = eddy_turnover_time_myr(size_pc, v_turb)

    assert m_s > 10.0
    assert var_s > 1.0
    assert peak_pdf > 0.0
    assert 3.0 < t_eddy < 4.5


# ---------------------------------------------------------------------------
# Strict domain, sign, boolean, type, and finiteness validation
# ---------------------------------------------------------------------------

_BAD_NON_NUMERIC: tuple[Any, ...] = (True, False, _FakeNumpyBool(1), "1.0", None, object(), 1 + 2j)
_BAD_NON_FINITE: tuple[float, ...] = (math.nan, math.inf, -math.inf)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, -1.0])
def test_sonic_and_alfvenic_mach_reject_bad_v_turb(bad: Any) -> None:
    with pytest.raises(ValueError):
        sonic_mach_number(bad, 1.0)
    with pytest.raises(ValueError):
        alfvenic_mach_number(bad, 1.0)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, 0.0, -1.0])
def test_sonic_and_alfvenic_mach_reject_bad_speeds(bad: Any) -> None:
    with pytest.raises(ValueError):
        sonic_mach_number(5.0, bad)
    with pytest.raises(ValueError):
        alfvenic_mach_number(5.0, bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, -0.1])
def test_lognormal_density_variance_rejects_bad_mach(bad: Any) -> None:
    with pytest.raises(ValueError):
        lognormal_density_variance(bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, 0.0, -0.4])
def test_lognormal_density_variance_rejects_bad_b_forcing(bad: Any) -> None:
    with pytest.raises(ValueError):
        lognormal_density_variance(5.0, b_forcing=bad)


@pytest.mark.parametrize(
    "bad", [True, False, _FakeNumpyBool(1), "1.0", object(), 1 + 2j, *_BAD_NON_FINITE, 0.0, -1.0]
)
def test_lognormal_density_variance_rejects_bad_beta_plasma(bad: Any) -> None:
    with pytest.raises(ValueError):
        lognormal_density_variance(5.0, beta_plasma=bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE])
def test_lognormal_volume_pdf_rejects_bad_s(bad: Any) -> None:
    with pytest.raises(ValueError):
        lognormal_volume_pdf(bad, 1.0)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, 0.0, -1.0])
def test_lognormal_volume_pdf_rejects_bad_sigma_s(bad: Any) -> None:
    with pytest.raises(ValueError):
        lognormal_volume_pdf(0.0, bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, -1.0])
def test_eddy_turnover_time_rejects_bad_scale(bad: Any) -> None:
    with pytest.raises(ValueError):
        eddy_turnover_time_myr(bad, 5.0)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, 0.0, -5.0])
def test_eddy_turnover_time_rejects_bad_velocity(bad: Any) -> None:
    with pytest.raises(ValueError):
        eddy_turnover_time_myr(10.0, bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, -1.0])
def test_kolmogorov_cascade_rejects_bad_non_negative_args(bad: Any) -> None:
    with pytest.raises(ValueError):
        kolmogorov_cascade_velocity_kms(bad, 100.0, 10.0)
    with pytest.raises(ValueError):
        kolmogorov_cascade_velocity_kms(10.0, 100.0, bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, 0.0, -1.0])
def test_kolmogorov_cascade_rejects_bad_positive_args(bad: Any) -> None:
    with pytest.raises(ValueError):
        kolmogorov_cascade_velocity_kms(10.0, bad, 10.0)
    with pytest.raises(ValueError):
        kolmogorov_cascade_velocity_kms(10.0, 100.0, 10.0, exponent=bad)


@pytest.mark.parametrize("bad", [*_BAD_NON_NUMERIC, *_BAD_NON_FINITE, -1.0])
def test_larson81_linewidth_rejects_bad_size(bad: Any) -> None:
    with pytest.raises(ValueError):
        larson81_linewidth_kms(bad)
