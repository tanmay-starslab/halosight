"""Tests for early-type galaxy Fundamental Plane, Faber-Jackson, and dynamical mass scaling."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.galaxy_scaling_fundamental_plane import (
    BERNARDI03_FP_PARAMS,
    DEFAULT_FJ_L_REF_LSUN,
    DEFAULT_FJ_SIGMA_REF_KMS,
    DEFAULT_FP_A,
    DEFAULT_FP_B,
    DEFAULT_FP_C,
    DEFAULT_VIRIAL_BETA,
    EarlyTypeDynamicalSummary,
    FundamentalPlaneParams,
    G_KPC_KMS2_PER_MSUN,
    SERSIC_N_MAX,
    SERSIC_N_MIN,
    bernardi03_fundamental_plane_re_kpc,
    cappellari06_sersic_virial_beta,
    dark_matter_fraction_re,
    dynamical_mass_msun,
    early_type_dynamical_summary,
    faber_jackson_luminosity_lsun,
    mean_effective_sb_mag_arcsec2,
    virial_mass_to_light_ratio,
)


class TestCappellari06SersicVirialBeta:
    """Tests for Cappellari et al. (2006, Eq. 20) Sersic virial factor K(n)."""

    def test_reference_values(self) -> None:
        # K(n) = 8.87 - 0.831*n + 0.0241*n^2
        assert cappellari06_sersic_virial_beta(1.0) == pytest.approx(8.0631, rel=1e-12)
        assert cappellari06_sersic_virial_beta(4.0) == pytest.approx(5.9316, rel=1e-12)
        assert cappellari06_sersic_virial_beta(0.5) == pytest.approx(8.460525, rel=1e-12)
        assert cappellari06_sersic_virial_beta(10.0) == pytest.approx(2.97, rel=1e-12)

    def test_monotonically_decreasing_over_valid_domain(self) -> None:
        grid = [SERSIC_N_MIN + 0.25 * i for i in range(int((SERSIC_N_MAX - SERSIC_N_MIN) / 0.25) + 1)]
        values = [cappellari06_sersic_virial_beta(n) for n in grid]
        for earlier, later in zip(values, values[1:]):
            assert earlier > later

    @pytest.mark.parametrize(
        "bad_n",
        [0.0, -1.0, 0.4999, 10.0001, 15.0, float("nan"), float("inf"), float("-inf"), True, False, "4.0"],
    )
    def test_invalid_sersic_n_raises(self, bad_n: Any) -> None:
        with pytest.raises(ValueError):
            cappellari06_sersic_virial_beta(bad_n)


class TestDynamicalMassMsun:
    """Tests for Cappellari et al. (2006) virial dynamical mass M_dyn."""

    def test_fiducial_etg_value(self) -> None:
        # sigma_e = 200 km/s, R_e = 2.5 kpc, beta = 5.0 -> ~1.16e11 Msun
        m_dyn = dynamical_mass_msun(200.0, 2.5)
        assert m_dyn == pytest.approx(1.1625427e11, rel=1e-5)
        assert m_dyn == pytest.approx(1.16e11, rel=1e-2)
        assert G_KPC_KMS2_PER_MSUN == pytest.approx(4.30091727e-6, rel=1e-6)

    def test_exact_virial_scaling(self) -> None:
        base = dynamical_mass_msun(150.0, 3.0, virial_beta=5.0)
        assert dynamical_mass_msun(300.0, 3.0, virial_beta=5.0) == pytest.approx(4.0 * base, rel=1e-12)
        assert dynamical_mass_msun(150.0, 6.0, virial_beta=5.0) == pytest.approx(2.0 * base, rel=1e-12)
        assert dynamical_mass_msun(150.0, 3.0, virial_beta=10.0) == pytest.approx(2.0 * base, rel=1e-12)

    def test_with_sersic_beta(self) -> None:
        beta_devauc = cappellari06_sersic_virial_beta(4.0)
        m_sersic = dynamical_mass_msun(200.0, 2.5, virial_beta=beta_devauc)
        m_default = dynamical_mass_msun(200.0, 2.5)
        assert m_sersic / m_default == pytest.approx(beta_devauc / DEFAULT_VIRIAL_BETA, rel=1e-12)

    @pytest.mark.parametrize(
        "sigma,r_eff,beta",
        [
            (0.0, 2.5, 5.0),
            (-200.0, 2.5, 5.0),
            (200.0, 0.0, 5.0),
            (200.0, -2.5, 5.0),
            (200.0, 2.5, 0.0),
            (200.0, 2.5, -5.0),
            (float("nan"), 2.5, 5.0),
            (200.0, float("inf"), 5.0),
            (True, 2.5, 5.0),
            (200.0, False, 5.0),
            (200.0, 2.5, True),
            (1e200, 1e200, 5.0),
        ],
    )
    def test_invalid_inputs_raise(self, sigma: Any, r_eff: Any, beta: Any) -> None:
        with pytest.raises(ValueError):
            dynamical_mass_msun(sigma, r_eff, virial_beta=beta)


class TestDarkMatterFractionRe:
    """Tests for dark-matter fraction f_DM = 1 - M_star / M_dyn."""

    def test_positive_zero_and_negative_imf_mismatch(self) -> None:
        assert dark_matter_fraction_re(7.0e10, 1.0e11) == pytest.approx(0.3, rel=1e-12)
        assert dark_matter_fraction_re(1.0e11, 1.0e11) == pytest.approx(0.0, abs=1e-15)
        # Observational IMF mismatch (M_star > M_dyn) must NOT be clamped
        f_dm_neg = dark_matter_fraction_re(1.25e11, 1.0e11)
        assert f_dm_neg < 0.0
        assert f_dm_neg == pytest.approx(-0.25, rel=1e-12)

    @pytest.mark.parametrize(
        "m_star,m_dyn",
        [
            (0.0, 1e11),
            (-1e10, 1e11),
            (1e10, 0.0),
            (1e10, -1e11),
            (float("nan"), 1e11),
            (1e10, float("inf")),
            (True, 1e11),
            (1e10, False),
            (1e308, 1e-308),
        ],
    )
    def test_invalid_inputs_raise(self, m_star: Any, m_dyn: Any) -> None:
        with pytest.raises(ValueError):
            dark_matter_fraction_re(m_star, m_dyn)


class TestBernardi03FundamentalPlane:
    """Tests for Bernardi et al. (2003) SDSS orthogonal Fundamental Plane."""

    def test_fiducial_etg_radius(self) -> None:
        # sigma = 200 km/s, <mu_e> = 20.0 mag/arcsec^2
        expected = 10.0 ** (DEFAULT_FP_A * math.log10(200.0) + DEFAULT_FP_B * 20.0 + DEFAULT_FP_C)
        r_eff = bernardi03_fundamental_plane_re_kpc(200.0, 20.0)
        assert r_eff == pytest.approx(expected, rel=1e-12)
        assert r_eff == pytest.approx(4.4518, rel=1e-3)

    def test_monotonicity_with_sigma_and_surface_brightness(self) -> None:
        r_base = bernardi03_fundamental_plane_re_kpc(200.0, 20.0)
        # Higher sigma -> larger R_e
        assert bernardi03_fundamental_plane_re_kpc(250.0, 20.0) > r_base
        assert bernardi03_fundamental_plane_re_kpc(150.0, 20.0) < r_base
        # Fainter (numerically larger) <mu_e> -> larger R_e
        assert bernardi03_fundamental_plane_re_kpc(200.0, 21.0) > r_base
        assert bernardi03_fundamental_plane_re_kpc(200.0, 19.0) < r_base

    def test_custom_coefficients(self) -> None:
        r_eff = bernardi03_fundamental_plane_re_kpc(
            100.0, 20.0, a_fp=1.25, b_fp=0.32, c_fp=-8.9
        )
        # log10(R_e) = 1.25 * 2.0 + 0.32 * 20.0 - 8.9 = 2.5 + 6.4 - 8.9 = 0.0 -> R_e = 1.0 kpc
        assert r_eff == pytest.approx(1.0, rel=1e-12)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"sigma_kms": 0.0, "mean_sb_i_mag_arcsec2": 20.0},
            {"sigma_kms": -100.0, "mean_sb_i_mag_arcsec2": 20.0},
            {"sigma_kms": float("nan"), "mean_sb_i_mag_arcsec2": 20.0},
            {"sigma_kms": 200.0, "mean_sb_i_mag_arcsec2": float("inf")},
            {"sigma_kms": True, "mean_sb_i_mag_arcsec2": 20.0},
            {"sigma_kms": 200.0, "mean_sb_i_mag_arcsec2": False},
            {"sigma_kms": 200.0, "mean_sb_i_mag_arcsec2": 20.0, "a_fp": float("nan")},
            {"sigma_kms": 200.0, "mean_sb_i_mag_arcsec2": 20.0, "b_fp": True},
            {"sigma_kms": 200.0, "mean_sb_i_mag_arcsec2": 20.0, "c_fp": float("-inf")},
            {"sigma_kms": 200.0, "mean_sb_i_mag_arcsec2": 2000.0},
            {"sigma_kms": 200.0, "mean_sb_i_mag_arcsec2": -2000.0},
        ],
    )
    def test_invalid_inputs_raise(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            bernardi03_fundamental_plane_re_kpc(**kwargs)


class TestFaberJacksonLuminosity:
    """Tests for Faber & Jackson (1976) luminosity-velocity dispersion relation."""

    def test_exact_reference_point(self) -> None:
        assert faber_jackson_luminosity_lsun(DEFAULT_FJ_SIGMA_REF_KMS) == DEFAULT_FJ_L_REF_LSUN
        assert (
            faber_jackson_luminosity_lsun(150.0, l_ref_lsun=1.5e10, sigma_ref_kms=150.0)
            == 1.5e10
        )

    def test_sigma_fourth_scaling(self) -> None:
        l_ref = faber_jackson_luminosity_lsun(200.0)
        assert faber_jackson_luminosity_lsun(400.0) == pytest.approx(16.0 * l_ref, rel=1e-12)
        assert faber_jackson_luminosity_lsun(100.0) == pytest.approx(l_ref / 16.0, rel=1e-12)

    def test_custom_slope(self) -> None:
        lum = faber_jackson_luminosity_lsun(
            400.0, l_ref_lsun=1.0e10, sigma_ref_kms=200.0, slope=3.5
        )
        assert lum == pytest.approx(1.0e10 * (2.0**3.5), rel=1e-12)

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"sigma_kms": 0.0},
            {"sigma_kms": -200.0},
            {"sigma_kms": float("nan")},
            {"sigma_kms": True},
            {"sigma_kms": 200.0, "l_ref_lsun": 0.0},
            {"sigma_kms": 200.0, "sigma_ref_kms": -100.0},
            {"sigma_kms": 200.0, "slope": 0.0},
            {"sigma_kms": 200.0, "slope": -4.0},
            {"sigma_kms": 200.0, "slope": False},
            {"sigma_kms": 1e100, "slope": 10.0},
        ],
    )
    def test_invalid_inputs_raise(self, kwargs: dict[str, Any]) -> None:
        with pytest.raises(ValueError):
            faber_jackson_luminosity_lsun(**kwargs)


class TestVirialMassToLightRatio:
    """Tests for virial dynamical mass-to-light ratio (M/L)_dyn."""

    def test_exact_ratio(self) -> None:
        assert virial_mass_to_light_ratio(1.2e11, 2.0e10) == pytest.approx(6.0, rel=1e-12)

    @pytest.mark.parametrize(
        "m_dyn,lum",
        [
            (0.0, 1e10),
            (-1e11, 1e10),
            (1e11, 0.0),
            (1e11, -1e10),
            (float("inf"), 1e10),
            (1e11, float("nan")),
            (True, 1e10),
            (1e11, False),
            (1e308, 1e-308),
        ],
    )
    def test_invalid_inputs_raise(self, m_dyn: Any, lum: Any) -> None:
        with pytest.raises(ValueError):
            virial_mass_to_light_ratio(m_dyn, lum)


class TestMeanEffectiveSurfaceBrightness:
    """Tests for mean surface brightness within R_e, <mu_e>."""

    def test_exact_factor_of_two(self) -> None:
        # When 2 * pi * R_e^2 == 1 -> R_e = 1 / sqrt(2 * pi), log10 term is 0
        r_unit = 1.0 / math.sqrt(2.0 * math.pi)
        assert mean_effective_sb_mag_arcsec2(15.0, r_unit) == pytest.approx(15.0, abs=1e-14)

    def test_reference_calculation_and_radius_scaling(self) -> None:
        mu_10 = mean_effective_sb_mag_arcsec2(14.0, 10.0)
        expected = 14.0 + 2.5 * math.log10(2.0 * math.pi * 100.0)
        assert mu_10 == pytest.approx(expected, rel=1e-12)
        # Doubling R_e at fixed m_app increases <mu_e> by +5 * log10(2)
        mu_20 = mean_effective_sb_mag_arcsec2(14.0, 20.0)
        assert (mu_20 - mu_10) == pytest.approx(5.0 * math.log10(2.0), rel=1e-12)

    def test_negative_magnitude_and_extreme_radius_stability(self) -> None:
        assert math.isfinite(mean_effective_sb_mag_arcsec2(-21.5, 5.0))
        # Direct R_e^2 would overflow for 1e200 and underflow for 1e-200
        mu_huge = mean_effective_sb_mag_arcsec2(10.0, 1e200)
        mu_tiny = mean_effective_sb_mag_arcsec2(10.0, 1e-200)
        assert mu_huge == pytest.approx(10.0 + 2.5 * (math.log10(2.0 * math.pi) + 400.0), rel=1e-12)
        assert mu_tiny == pytest.approx(10.0 + 2.5 * (math.log10(2.0 * math.pi) - 400.0), rel=1e-12)

    @pytest.mark.parametrize(
        "m_app,r_eff",
        [
            (15.0, 0.0),
            (15.0, -1.0),
            (float("nan"), 5.0),
            (float("inf"), 5.0),
            (15.0, float("inf")),
            (True, 5.0),
            (15.0, False),
        ],
    )
    def test_invalid_inputs_raise(self, m_app: Any, r_eff: Any) -> None:
        with pytest.raises(ValueError):
            mean_effective_sb_mag_arcsec2(m_app, r_eff)


class TestDataclassesAndSummary:
    """Tests for frozen dataclasses and early_type_dynamical_summary."""

    def test_fundamental_plane_params_frozen_and_validated(self) -> None:
        assert BERNARDI03_FP_PARAMS == FundamentalPlaneParams(
            a_fp=DEFAULT_FP_A, b_fp=DEFAULT_FP_B, c_fp=DEFAULT_FP_C
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            BERNARDI03_FP_PARAMS.a_fp = 2.0  # type: ignore[misc]
        with pytest.raises(ValueError):
            FundamentalPlaneParams(a_fp=float("nan"))
        with pytest.raises(ValueError):
            FundamentalPlaneParams(b_fp=True)

    def test_early_type_dynamical_summary_default_and_sersic(self) -> None:
        summary = early_type_dynamical_summary(200.0, 2.5, 8.0e10, 2.0e10)
        assert isinstance(summary, EarlyTypeDynamicalSummary)
        assert summary.virial_beta == DEFAULT_VIRIAL_BETA
        assert summary.sersic_n is None
        assert summary.m_dyn_msun == pytest.approx(dynamical_mass_msun(200.0, 2.5), rel=1e-12)
        assert summary.ml_star_msun_per_lsun / summary.ml_dyn_msun_per_lsun == pytest.approx(
            1.0 - summary.dark_matter_fraction, rel=1e-12
        )

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.virial_beta = 6.0  # type: ignore[misc]

        summary_n4 = early_type_dynamical_summary(200.0, 2.5, 8.0e10, 2.0e10, sersic_n=4.0)
        assert summary_n4.sersic_n == 4.0
        assert summary_n4.virial_beta == pytest.approx(cappellari06_sersic_virial_beta(4.0), rel=1e-12)

        summary_beta = early_type_dynamical_summary(200.0, 2.5, 8.0e10, 2.0e10, virial_beta=6.0)
        assert summary_beta.sersic_n is None
        assert summary_beta.virial_beta == 6.0

    def test_summary_mutually_exclusive_beta_and_sersic(self) -> None:
        with pytest.raises(ValueError, match="at most one"):
            early_type_dynamical_summary(
                200.0, 2.5, 8.0e10, 2.0e10, sersic_n=4.0, virial_beta=5.0
            )
