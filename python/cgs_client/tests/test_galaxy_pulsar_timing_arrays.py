"""Tests for cgs_client.galaxy_pulsar_timing_arrays."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client.galaxy_pulsar_timing_arrays import (
    DEFAULT_GWB_A_YR,
    DEFAULT_GWB_ALPHA_STRAIN,
    DEFAULT_GWB_GAMMA_PSD,
    F_YR_HZ,
    JULIAN_YEAR_S,
    NS_PER_S,
    PTAGWBForecast,
    PTAPairCorrelation,
    angular_separation_deg,
    evaluate_pta_pair_correlation,
    hellings_downs_correlation,
    pta_dipole_correlation,
    pta_gwb_psd_s3,
    pta_monopole_correlation,
    pta_number_of_pairs,
    pta_timing_residual_rms_ns,
    summarize_pta_gwb,
)


class TestHellingsDownsCorrelation:
    """Tests for the Hellings & Downs (1983) overlap reduction function."""

    def test_exact_boundary_values(self) -> None:
        assert hellings_downs_correlation(0.0) == 0.5
        assert hellings_downs_correlation(0.0, include_pulsar_term=False) == 0.5
        assert hellings_downs_correlation(0.0, include_pulsar_term=True) == 1.0
        assert hellings_downs_correlation(180.0) == 0.25
        assert hellings_downs_correlation(180.0, include_pulsar_term=True) == 0.25

    def test_pulsar_term_only_applies_at_zero_separation(self) -> None:
        for sep in (1e-9, 1e-4, 15.0, 90.0, 179.999, 180.0):
            assert hellings_downs_correlation(sep, include_pulsar_term=True) == hellings_downs_correlation(
                sep, include_pulsar_term=False
            )

    def test_exact_minimum_location_and_value(self) -> None:
        # dGamma/dx = -1/4 + (3/2)(ln x + 1) = 0 => x_min = exp(-5/6)
        x_min = math.exp(-5.0 / 6.0)
        theta_min_deg = math.degrees(2.0 * math.asin(math.sqrt(x_min)))
        gamma_min = hellings_downs_correlation(theta_min_deg)
        expected_min = 0.5 - 1.5 * x_min

        assert 82.0 < theta_min_deg < 85.0
        assert gamma_min == pytest.approx(expected_min, rel=1e-12)
        assert -0.155 < gamma_min < -0.145
        # Strictly lower than neighbors on either side
        assert gamma_min < hellings_downs_correlation(theta_min_deg - 0.5)
        assert gamma_min < hellings_downs_correlation(theta_min_deg + 0.5)

    def test_zero_crossings(self) -> None:
        # First zero crossing near 49.3 deg: positive below, negative above
        assert hellings_downs_correlation(49.2) > 0.0
        assert hellings_downs_correlation(49.4) < 0.0
        assert abs(hellings_downs_correlation(49.3)) < 1e-3

        # Second zero crossing near 121.8 deg: negative below, positive above
        assert hellings_downs_correlation(121.7) < 0.0
        assert hellings_downs_correlation(121.9) > 0.0
        assert abs(hellings_downs_correlation(121.8)) < 1e-3

    def test_small_angle_cancellation_free(self) -> None:
        # For tiny theta > 0, x = sin^2(theta/2) > 0 and x ln(x) < 0,
        # so Gamma_HD approaches 0.5 smoothly from below (and rounds to 0.5
        # once |x ln x| falls below float64 ULP around 1e-8 deg).
        vals = [hellings_downs_correlation(a) for a in (1e-2, 1e-4, 1e-6)]
        for v in vals:
            assert math.isfinite(v)
            assert v < 0.5
        assert vals[0] < vals[1] < vals[2]
        tiny = hellings_downs_correlation(1e-8)
        assert math.isfinite(tiny)
        assert tiny <= 0.5
        assert tiny == pytest.approx(0.5, abs=1e-12)

    @pytest.mark.parametrize("sep_deg", [30.0, 60.0, 90.0, 120.0, 150.0])
    def test_matches_direct_cosine_formula_at_moderate_angles(self, sep_deg: float) -> None:
        x = 0.5 * (1.0 - math.cos(math.radians(sep_deg)))
        expected = 0.5 - 0.25 * x + 1.5 * x * math.log(x)
        assert hellings_downs_correlation(sep_deg) == pytest.approx(expected, rel=1e-14)

    def test_sky_average_is_zero(self) -> None:
        # (1/2) * int_0^pi Gamma_HD(theta) sin(theta) dtheta = int_0^1 Gamma_HD(x) dx = 0
        n_steps = 4000
        dtheta = math.pi / n_steps
        integral = 0.0
        for i in range(n_steps):
            theta_rad = (i + 0.5) * dtheta
            gamma = hellings_downs_correlation(math.degrees(theta_rad))
            integral += 0.5 * gamma * math.sin(theta_rad) * dtheta
        assert integral == pytest.approx(0.0, abs=1e-5)


class TestMonopoleAndDipoleTemplates:
    """Tests for monopole and dipole diagnostic spatial correlation templates."""

    @pytest.mark.parametrize("sep_deg", [0.0, 15.0, 45.0, 90.0, 135.0, 180.0])
    def test_monopole_is_unity(self, sep_deg: float) -> None:
        assert pta_monopole_correlation(sep_deg) == 1.0

    def test_dipole_cardinal_angles_and_antisymmetry(self) -> None:
        assert pta_dipole_correlation(0.0) == 1.0
        assert pta_dipole_correlation(90.0) == 0.0
        assert pta_dipole_correlation(180.0) == -1.0
        for sep_deg in (10.0, 37.5, 60.0, 89.0):
            val = pta_dipole_correlation(sep_deg)
            assert val == pytest.approx(math.cos(math.radians(sep_deg)), rel=1e-15)
            assert val == pytest.approx(-pta_dipole_correlation(180.0 - sep_deg), abs=1e-15)


class TestNumberOfPairs:
    """Tests for distinct pulsar pair counts."""

    @pytest.mark.parametrize(
        ("n_pulsars", "expected_pairs"),
        [
            (2, 1),
            (3, 3),
            (10, 45),
            (68, 2278),  # NANOGrav 15-yr dataset
            (100, 4950),
        ],
    )
    def test_exact_pair_counts(self, n_pulsars: int, expected_pairs: int) -> None:
        result = pta_number_of_pairs(n_pulsars)
        assert isinstance(result, int)
        assert result == expected_pairs


class TestGWBPsdAndTimingResidualRms:
    """Tests for GWB one-sided timing-residual PSD and red-noise RMS."""

    def test_psd_at_reference_frequency(self) -> None:
        expected = (DEFAULT_GWB_A_YR**2) / (12.0 * math.pi**2 * (F_YR_HZ**3))
        assert pta_gwb_psd_s3(F_YR_HZ) == pytest.approx(expected, rel=1e-13)

    def test_psd_frequency_and_amplitude_scaling(self) -> None:
        f0 = 1e-8
        s0 = pta_gwb_psd_s3(f0)
        s1 = pta_gwb_psd_s3(2.0 * f0)
        assert s1 / s0 == pytest.approx(2.0 ** (-DEFAULT_GWB_GAMMA_PSD), rel=1e-13)

        s_double_a = pta_gwb_psd_s3(f0, a_yr=2.0 * DEFAULT_GWB_A_YR)
        assert s_double_a / s0 == pytest.approx(4.0, rel=1e-13)

    def test_timing_residual_rms_nanograv_15yr_benchmark(self) -> None:
        rms_15yr = pta_timing_residual_rms_ns(15.0)
        # Analytical check: A_yr / sqrt(12 pi^2 * (10/3)) * yr_s * 15^(5/3) * 1e9
        expected = (
            DEFAULT_GWB_A_YR
            / math.sqrt(12.0 * math.pi**2 * (10.0 / 3.0))
            * JULIAN_YEAR_S
            * (15.0 ** (5.0 / 3.0))
            * NS_PER_S
        )
        assert rms_15yr == pytest.approx(expected, rel=1e-13)
        assert 100.0 < rms_15yr < 400.0

    def test_timing_residual_rms_matches_numerical_psd_integral(self) -> None:
        # Numerically integrate S_R(f) df = int f S_R(f) d(ln f) over [f_min, 1e4 * f_min]
        t_obs_yr = 12.5
        a_yr = 2.0e-15
        alpha = -0.5
        gamma = 3.0 - 2.0 * alpha
        f_min = 1.0 / (t_obs_yr * JULIAN_YEAR_S)
        f_max = 1.0e5 * f_min

        n_steps = 4000
        ln_f0 = math.log(f_min)
        ln_f1 = math.log(f_max)
        dlnf = (ln_f1 - ln_f0) / n_steps
        variance_s2 = 0.0
        for i in range(n_steps):
            f_mid = math.exp(ln_f0 + (i + 0.5) * dlnf)
            variance_s2 += f_mid * pta_gwb_psd_s3(f_mid, a_yr=a_yr, gamma_psd=gamma) * dlnf

        numerical_rms_ns = math.sqrt(variance_s2) * NS_PER_S
        analytical_rms_ns = pta_timing_residual_rms_ns(t_obs_yr, a_yr=a_yr, alpha_strain=alpha)
        assert analytical_rms_ns == pytest.approx(numerical_rms_ns, rel=1e-5)

    def test_timing_residual_rms_scaling_laws(self) -> None:
        r1 = pta_timing_residual_rms_ns(10.0)
        r2 = pta_timing_residual_rms_ns(20.0)
        # For alpha = -2/3, (gamma - 1)/2 = 5/3
        assert r2 / r1 == pytest.approx(2.0 ** (5.0 / 3.0), rel=1e-13)

        r_double_a = pta_timing_residual_rms_ns(10.0, a_yr=2.0 * DEFAULT_GWB_A_YR)
        assert r_double_a / r1 == pytest.approx(2.0, rel=1e-13)


class TestAngularSeparation:
    """Tests for numerically stable Vincenty great-circle angular separation."""

    def test_cardinal_and_pole_separations(self) -> None:
        assert angular_separation_deg(120.0, -35.0, 120.0, -35.0) == 0.0
        assert angular_separation_deg(0.0, 0.0, 90.0, 0.0) == pytest.approx(90.0, abs=1e-13)
        assert angular_separation_deg(0.0, 90.0, 137.0, -90.0) == pytest.approx(180.0, abs=1e-13)
        assert angular_separation_deg(42.0, 0.0, 199.0, 90.0) == pytest.approx(90.0, abs=1e-13)
        assert angular_separation_deg(30.0, 25.0, 210.0, -25.0) == pytest.approx(180.0, abs=1e-12)

    def test_ra_wraparound(self) -> None:
        assert angular_separation_deg(359.5, 0.0, 0.5, 0.0) == pytest.approx(1.0, rel=1e-13)
        assert angular_separation_deg(-1.0, 0.0, 1.0, 0.0) == pytest.approx(2.0, rel=1e-13)
        assert angular_separation_deg(720.0, 15.0, 0.0, 15.0) == pytest.approx(0.0, abs=1e-13)

    def test_tiny_and_near_antipodal_separations_no_cancellation(self) -> None:
        eps = 1.0e-7
        assert angular_separation_deg(10.0, 0.0, 10.0 + eps, 0.0) == pytest.approx(eps, rel=1e-7)
        # At dec = 60 deg, cos(60 deg) = 0.5
        assert angular_separation_deg(10.0, 60.0, 10.0 + eps, 60.0) == pytest.approx(0.5 * eps, rel=1e-7)
        # Near antipodal: 180 - eps
        assert angular_separation_deg(0.0, 0.0, 180.0 - eps, 0.0) == pytest.approx(180.0 - eps, rel=1e-12)

    def test_symmetry_and_triangle_inequality(self) -> None:
        p1 = (15.0, 20.0)
        p2 = (85.0, -10.0)
        p3 = (210.0, 45.0)
        d12 = angular_separation_deg(*p1, *p2)
        d21 = angular_separation_deg(*p2, *p1)
        d23 = angular_separation_deg(*p2, *p3)
        d13 = angular_separation_deg(*p1, *p3)

        assert d12 == pytest.approx(d21, rel=1e-15)
        assert d13 <= d12 + d23 + 1e-12


class TestDataclassesAndSummaries:
    """Tests for frozen dataclasses and summary helper functions."""

    def test_evaluate_pta_pair_correlation_frozen(self) -> None:
        corr = evaluate_pta_pair_correlation(0.0, include_pulsar_term=True)
        assert isinstance(corr, PTAPairCorrelation)
        assert corr.sep_deg == 0.0
        assert corr.hellings_downs == 1.0
        assert corr.monopole == 1.0
        assert corr.dipole == 1.0
        assert corr.include_pulsar_term is True

        with pytest.raises(FrozenInstanceError):
            corr.sep_deg = 10.0  # type: ignore[misc]

    def test_summarize_pta_gwb_consistency_and_frozen(self) -> None:
        summary = summarize_pta_gwb(68, 15.0)
        assert isinstance(summary, PTAGWBForecast)
        assert summary.n_pulsars == 68
        assert summary.n_pairs == 2278
        assert summary.t_obs_yr == 15.0
        assert summary.a_yr == DEFAULT_GWB_A_YR
        assert summary.alpha_strain == DEFAULT_GWB_ALPHA_STRAIN
        assert summary.gamma_psd == pytest.approx(DEFAULT_GWB_GAMMA_PSD, rel=1e-15)
        assert summary.f_min_hz == pytest.approx(1.0 / (15.0 * JULIAN_YEAR_S), rel=1e-15)
        assert summary.psd_at_f_min_s3 == pytest.approx(pta_gwb_psd_s3(summary.f_min_hz), rel=1e-15)
        assert summary.psd_at_f_yr_s3 == pytest.approx(pta_gwb_psd_s3(F_YR_HZ), rel=1e-15)
        assert summary.timing_residual_rms_ns == pytest.approx(pta_timing_residual_rms_ns(15.0), rel=1e-15)

        with pytest.raises(FrozenInstanceError):
            summary.n_pulsars = 50  # type: ignore[misc]


class TestInputValidation:
    """Strict input validation tests across all public functions."""

    @pytest.mark.parametrize("bad_sep", [-0.1, 180.1, math.nan, math.inf, -math.inf, True, False])
    def test_rejects_invalid_sep_deg(self, bad_sep: object) -> None:
        with pytest.raises(ValueError):
            hellings_downs_correlation(bad_sep)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            pta_monopole_correlation(bad_sep)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            pta_dipole_correlation(bad_sep)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            evaluate_pta_pair_correlation(bad_sep)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_flag", [1, 0, "true", None])
    def test_rejects_non_bool_include_pulsar_term(self, bad_flag: object) -> None:
        with pytest.raises(ValueError):
            hellings_downs_correlation(0.0, include_pulsar_term=bad_flag)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_n", [0, 1, -5, 2.0, 3.5, True, False, "5", None])
    def test_rejects_invalid_n_pulsars(self, bad_n: object) -> None:
        with pytest.raises(ValueError):
            pta_number_of_pairs(bad_n)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            summarize_pta_gwb(bad_n, 15.0)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, True, False, "1.0"])
    def test_rejects_non_positive_psd_and_rms_inputs(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            pta_gwb_psd_s3(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            pta_gwb_psd_s3(1e-8, a_yr=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            pta_timing_residual_rms_ns(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            pta_timing_residual_rms_ns(15.0, a_yr=bad_val)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_gamma", [1.0, 0.5, -2.0, math.nan, math.inf, True])
    def test_rejects_non_convergent_gamma_psd(self, bad_gamma: object) -> None:
        with pytest.raises(ValueError):
            pta_gwb_psd_s3(1e-8, gamma_psd=bad_gamma)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_alpha", [1.0, 1.5, math.nan, math.inf, True])
    def test_rejects_non_convergent_alpha_strain(self, bad_alpha: object) -> None:
        with pytest.raises(ValueError):
            pta_timing_residual_rms_ns(15.0, alpha_strain=bad_alpha)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            summarize_pta_gwb(10, 15.0, alpha_strain=bad_alpha)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_dec", [-90.1, 90.1, math.nan, math.inf, True, False])
    def test_rejects_invalid_declination(self, bad_dec: object) -> None:
        with pytest.raises(ValueError):
            angular_separation_deg(0.0, bad_dec, 10.0, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            angular_separation_deg(0.0, 0.0, 10.0, bad_dec)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_ra", [math.nan, math.inf, -math.inf, True, False, "0"])
    def test_rejects_invalid_ra(self, bad_ra: object) -> None:
        with pytest.raises(ValueError):
            angular_separation_deg(bad_ra, 0.0, 10.0, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            angular_separation_deg(0.0, 0.0, bad_ra, 0.0)  # type: ignore[arg-type]

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError):
            pta_gwb_psd_s3(1e-300, a_yr=1e100, gamma_psd=5.0)
        with pytest.raises(ValueError):
            pta_timing_residual_rms_ns(1e200, a_yr=1e100, alpha_strain=-2.0)
