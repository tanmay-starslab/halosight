"""Unit tests for cgs_client.galaxy_xray_clusters_entropy."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from cgs_client.galaxy_xray_clusters_entropy import (
    CAVAGNOLO09_DEFAULT_ALPHA,
    CAVAGNOLO09_R_PIVOT_KPC,
    DEFAULT_F_BARYON,
    DEFAULT_H0_KMS_MPC,
    DEFAULT_MU_ICM,
    DEFAULT_OMEGA_LAMBDA,
    DEFAULT_OMEGA_M,
    JULIAN_YEAR_S,
    KEV_ERG,
    M_SUN_G,
    MP_G,
    PRATT10_F_BARYON_REF,
    PRATT10_H_REF,
    PRATT10_K500_NORM_KEV_CM2,
    PRATT10_M500_PIVOT_MSUN,
    STRONG_COOL_CORE_K0_MAX_KEV_CM2,
    VOIT05_BASELINE_NORM,
    VOIT05_BASELINE_SLOPE,
    WEAK_COOL_CORE_K0_MAX_KEV_CM2,
    Cavagnolo09EntropyProfile,
    ClusterEntropyProfileSample,
    ClusterEntropySummary,
    cavagnolo09_entropy_profile_kev_cm2,
    classical_cooling_flow_mdot_msun_yr,
    classify_cluster_cool_core,
    entropy_excess_kev_cm2,
    evaluate_entropy_profile_sample,
    summarize_cluster_entropy,
    voit05_baseline_entropy_k500_kev_cm2,
    voit05_gravity_only_profile_kev_cm2,
)


# ---------------------------------------------------------------------------
# Cavagnolo et al. (2009) ACCEPT entropy profile
# ---------------------------------------------------------------------------


class TestCavagnolo09EntropyProfile:
    """Tests for cavagnolo09_entropy_profile_kev_cm2."""

    def test_exact_central_floor_at_zero_radius(self) -> None:
        assert cavagnolo09_entropy_profile_kev_cm2(0.0, 18.5, 140.0) == 18.5
        assert cavagnolo09_entropy_profile_kev_cm2(0.0, 0.0, 140.0) == 0.0
        # Negative zero normalized cleanly to +0.0.
        res = cavagnolo09_entropy_profile_kev_cm2(-0.0, -0.0, 120.0)
        assert res == 0.0
        assert math.copysign(1.0, res) > 0.0

    def test_exact_sum_at_pivot_100_kpc(self) -> None:
        assert cavagnolo09_entropy_profile_kev_cm2(100.0, 15.0, 135.0) == 150.0
        assert (
            cavagnolo09_entropy_profile_kev_cm2(100.0, 220.0, 180.0, alpha=1.25)
            == 400.0
        )

    def test_strictly_increasing_with_radius(self) -> None:
        radii = [0.0, 1.0, 10.0, 30.0, 100.0, 300.0, 1000.0, 2500.0]
        entropies = [
            cavagnolo09_entropy_profile_kev_cm2(r, 20.0, 150.0) for r in radii
        ]
        for prev, curr in zip(entropies, entropies[1:]):
            assert curr > prev

    def test_power_law_scaling_with_custom_alpha(self) -> None:
        k0 = 12.0
        k100 = 100.0
        alpha = 1.2
        k_200 = cavagnolo09_entropy_profile_kev_cm2(200.0, k0, k100, alpha=alpha)
        expected = k0 + k100 * (2.0**alpha)
        assert k_200 == pytest.approx(expected, rel=1e-12)

    @pytest.mark.parametrize(
        ("kwargs", "match"),
        [
            ({"r_kpc": -1.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0}, "r_kpc"),
            ({"r_kpc": math.nan, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0}, "r_kpc"),
            ({"r_kpc": math.inf, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0}, "r_kpc"),
            ({"r_kpc": True, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0}, "r_kpc"),
            ({"r_kpc": 50.0, "k0_kev_cm2": -0.1, "k100_kev_cm2": 100.0}, "k0_kev_cm2"),
            ({"r_kpc": 50.0, "k0_kev_cm2": False, "k100_kev_cm2": 100.0}, "k0_kev_cm2"),
            ({"r_kpc": 50.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": 0.0}, "k100_kev_cm2"),
            ({"r_kpc": 50.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": -5.0}, "k100_kev_cm2"),
            ({"r_kpc": 50.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": True}, "k100_kev_cm2"),
            (
                {
                    "r_kpc": 50.0,
                    "k0_kev_cm2": 10.0,
                    "k100_kev_cm2": 100.0,
                    "alpha": 0.0,
                },
                "alpha",
            ),
            (
                {
                    "r_kpc": 50.0,
                    "k0_kev_cm2": 10.0,
                    "k100_kev_cm2": 100.0,
                    "alpha": -1.1,
                },
                "alpha",
            ),
            (
                {
                    "r_kpc": 50.0,
                    "k0_kev_cm2": 10.0,
                    "k100_kev_cm2": 100.0,
                    "alpha": True,
                },
                "alpha",
            ),
        ],
    )
    def test_invalid_inputs_rejected(
        self, kwargs: dict[str, Any], match: str
    ) -> None:
        with pytest.raises(ValueError, match=match):
            cavagnolo09_entropy_profile_kev_cm2(**kwargs)


# ---------------------------------------------------------------------------
# Cool-core classification
# ---------------------------------------------------------------------------


class TestClassifyClusterCoolCore:
    """Tests for classify_cluster_cool_core."""

    @pytest.mark.parametrize(
        ("k0", "expected"),
        [
            (0.0, "strong_cool_core"),
            (10.0, "strong_cool_core"),
            (STRONG_COOL_CORE_K0_MAX_KEV_CM2, "strong_cool_core"),
            (30.0001, "weak_cool_core"),
            (65.0, "weak_cool_core"),
            (WEAK_COOL_CORE_K0_MAX_KEV_CM2, "weak_cool_core"),
            (110.0001, "non_cool_core"),
            (350.0, "non_cool_core"),
        ],
    )
    def test_classification_thresholds(self, k0: float, expected: str) -> None:
        assert classify_cluster_cool_core(k0) == expected

    @pytest.mark.parametrize(
        "bad", [-1.0, math.nan, math.inf, -math.inf, True, False, "20"]
    )
    def test_invalid_k0_rejected(self, bad: Any) -> None:
        with pytest.raises(ValueError, match="k0_kev_cm2"):
            classify_cluster_cool_core(bad)


# ---------------------------------------------------------------------------
# Voit et al. (2005) / Pratt et al. (2010) K_500 scaling
# ---------------------------------------------------------------------------


class TestVoit05BaselineK500:
    """Tests for voit05_baseline_entropy_k500_kev_cm2."""

    def test_exact_reference_normalization_106_kev_cm2(self) -> None:
        k500 = voit05_baseline_entropy_k500_kev_cm2(
            PRATT10_M500_PIVOT_MSUN,
            redshift=0.0,
            f_baryon=PRATT10_F_BARYON_REF,
            h0_kms_mpc=PRATT10_H_REF * 100.0,
            omega_m=0.3,
            omega_lambda=0.7,
        )
        assert k500 == PRATT10_K500_NORM_KEV_CM2

    def test_mass_two_thirds_scaling(self) -> None:
        k_low = voit05_baseline_entropy_k500_kev_cm2(1.0e14)
        k_high = voit05_baseline_entropy_k500_kev_cm2(8.0e14)
        # 8^(2/3) == 4
        assert k_high / k_low == pytest.approx(4.0, rel=1e-12)

    def test_baryon_fraction_scaling(self) -> None:
        k_ref = voit05_baseline_entropy_k500_kev_cm2(5.0e14, f_baryon=0.175)
        k_half = voit05_baseline_entropy_k500_kev_cm2(5.0e14, f_baryon=0.0875)
        # (1/2)^(-2/3) == 2^(2/3)
        assert k_half / k_ref == pytest.approx(2.0 ** (2.0 / 3.0), rel=1e-12)

    def test_redshift_evolution_decreases_k500(self) -> None:
        k_z0 = voit05_baseline_entropy_k500_kev_cm2(5.0e14, redshift=0.0)
        k_z1 = voit05_baseline_entropy_k500_kev_cm2(5.0e14, redshift=1.0)
        ez1 = math.sqrt(DEFAULT_OMEGA_M * (2.0**3) + DEFAULT_OMEGA_LAMBDA)
        assert k_z1 < k_z0
        assert k_z1 / k_z0 == pytest.approx(ez1 ** (-2.0 / 3.0), rel=1e-12)

    def test_hubble_parameter_scaling(self) -> None:
        k_h70 = voit05_baseline_entropy_k500_kev_cm2(3.0e14, h0_kms_mpc=70.0)
        k_h35 = voit05_baseline_entropy_k500_kev_cm2(3.0e14, h0_kms_mpc=35.0)
        # (1/2)^(-4/3) == 2^(4/3)
        assert k_h35 / k_h70 == pytest.approx(2.0 ** (4.0 / 3.0), rel=1e-12)

    def test_planck18_default_massive_cluster(self) -> None:
        k500 = voit05_baseline_entropy_k500_kev_cm2(5.0e14)
        # Expected ~ 106 * 5^(2/3) * (0.1574/0.175)^(-2/3) * (0.6766/0.7)^(-4/3)
        # ~ 347 keV cm^2
        assert 300.0 < k500 < 400.0

    @pytest.mark.parametrize(
        ("kwargs", "match"),
        [
            ({"m500_msun": 0.0}, "m500_msun"),
            ({"m500_msun": -1.0e14}, "m500_msun"),
            ({"m500_msun": True}, "m500_msun"),
            ({"m500_msun": 1.0e14, "redshift": -0.1}, "redshift"),
            ({"m500_msun": 1.0e14, "redshift": False}, "redshift"),
            ({"m500_msun": 1.0e14, "f_baryon": 0.0}, "f_baryon"),
            ({"m500_msun": 1.0e14, "f_baryon": 1.05}, "f_baryon"),
            ({"m500_msun": 1.0e14, "h0_kms_mpc": 0.0}, "h0_kms_mpc"),
            ({"m500_msun": 1.0e14, "omega_m": 0.0}, "omega_m"),
            ({"m500_msun": 1.0e14, "omega_lambda": -0.1}, "omega_lambda"),
        ],
    )
    def test_invalid_inputs_rejected(
        self, kwargs: dict[str, Any], match: str
    ) -> None:
        with pytest.raises(ValueError, match=match):
            voit05_baseline_entropy_k500_kev_cm2(**kwargs)


# ---------------------------------------------------------------------------
# Voit et al. (2005) gravity-only baseline profile
# ---------------------------------------------------------------------------


class TestVoit05GravityOnlyProfile:
    """Tests for voit05_gravity_only_profile_kev_cm2."""

    def test_exact_value_at_r500(self) -> None:
        k500 = 250.0
        k_r500 = voit05_gravity_only_profile_kev_cm2(1.0, k500)
        assert k_r500 == pytest.approx(VOIT05_BASELINE_NORM * k500, rel=1e-15)

    def test_positive_and_rises_as_r_to_1_1(self) -> None:
        k500 = 300.0
        k_01 = voit05_gravity_only_profile_kev_cm2(0.1, k500)
        k_05 = voit05_gravity_only_profile_kev_cm2(0.5, k500)
        k_10 = voit05_gravity_only_profile_kev_cm2(1.0, k500)
        assert 0.0 < k_01 < k_05 < k_10
        assert k_10 / k_01 == pytest.approx(10.0**VOIT05_BASELINE_SLOPE, rel=1e-12)
        assert k_10 / k_05 == pytest.approx(2.0**VOIT05_BASELINE_SLOPE, rel=1e-12)

    def test_custom_norm_and_slope(self) -> None:
        val = voit05_gravity_only_profile_kev_cm2(0.5, 200.0, norm=1.32, slope=1.2)
        assert val == pytest.approx(1.32 * 200.0 * (0.5**1.2), rel=1e-12)

    @pytest.mark.parametrize(
        ("kwargs", "match"),
        [
            ({"r_over_r500": 0.0, "k500_kev_cm2": 200.0}, "r_over_r500"),
            ({"r_over_r500": -0.2, "k500_kev_cm2": 200.0}, "r_over_r500"),
            ({"r_over_r500": True, "k500_kev_cm2": 200.0}, "r_over_r500"),
            ({"r_over_r500": 0.5, "k500_kev_cm2": 0.0}, "k500_kev_cm2"),
            ({"r_over_r500": 0.5, "k500_kev_cm2": 200.0, "norm": 0.0}, "norm"),
            ({"r_over_r500": 0.5, "k500_kev_cm2": 200.0, "slope": -1.1}, "slope"),
        ],
    )
    def test_invalid_inputs_rejected(
        self, kwargs: dict[str, Any], match: str
    ) -> None:
        with pytest.raises(ValueError, match=match):
            voit05_gravity_only_profile_kev_cm2(**kwargs)


# ---------------------------------------------------------------------------
# Fabian (1994) classical cooling-flow mass deposition rate
# ---------------------------------------------------------------------------


class TestClassicalCoolingFlowMdot:
    """Tests for classical_cooling_flow_mdot_msun_yr."""

    def test_massive_cool_core_cluster_benchmark(self) -> None:
        # L_cool = 1e44 - 1e45 erg/s, T = 4 keV -> ~98 - 978 M_sun/yr
        mdot_low = classical_cooling_flow_mdot_msun_yr(1.0e44, 4.0)
        mdot_high = classical_cooling_flow_mdot_msun_yr(1.0e45, 4.0)
        assert 90.0 < mdot_low < 110.0
        assert 900.0 < mdot_high < 1100.0
        assert mdot_high / mdot_low == pytest.approx(10.0, rel=1e-12)

    def test_exact_analytic_formula(self) -> None:
        l_cool = 3.5e44
        temp_kev = 5.2
        mu = 0.61
        expected = (
            (2.0 * mu * MP_G * l_cool) / (5.0 * temp_kev * KEV_ERG)
        ) * (JULIAN_YEAR_S / M_SUN_G)
        assert classical_cooling_flow_mdot_msun_yr(
            l_cool, temp_kev, mu=mu
        ) == pytest.approx(expected, rel=1e-12)

    def test_inverse_temperature_scaling(self) -> None:
        mdot_4 = classical_cooling_flow_mdot_msun_yr(2.0e44, 4.0)
        mdot_8 = classical_cooling_flow_mdot_msun_yr(2.0e44, 8.0)
        assert mdot_4 / mdot_8 == pytest.approx(2.0, rel=1e-12)

    @pytest.mark.parametrize(
        ("kwargs", "match"),
        [
            ({"l_cool_erg_s": 0.0, "temp_kev": 4.0}, "l_cool_erg_s"),
            ({"l_cool_erg_s": -1.0e44, "temp_kev": 4.0}, "l_cool_erg_s"),
            ({"l_cool_erg_s": True, "temp_kev": 4.0}, "l_cool_erg_s"),
            ({"l_cool_erg_s": 1.0e44, "temp_kev": 0.0}, "temp_kev"),
            ({"l_cool_erg_s": 1.0e44, "temp_kev": math.nan}, "temp_kev"),
            ({"l_cool_erg_s": 1.0e44, "temp_kev": 4.0, "mu": 0.0}, "mu"),
            ({"l_cool_erg_s": 1.0e44, "temp_kev": 4.0, "mu": False}, "mu"),
        ],
    )
    def test_invalid_inputs_rejected(
        self, kwargs: dict[str, Any], match: str
    ) -> None:
        with pytest.raises(ValueError, match=match):
            classical_cooling_flow_mdot_msun_yr(**kwargs)


# ---------------------------------------------------------------------------
# Non-gravitational feedback entropy excess
# ---------------------------------------------------------------------------


class TestEntropyExcess:
    """Tests for entropy_excess_kev_cm2."""

    def test_positive_zero_and_negative_excess(self) -> None:
        assert entropy_excess_kev_cm2(180.0, 120.0) == pytest.approx(60.0)
        assert entropy_excess_kev_cm2(120.0, 120.0) == 0.0
        assert entropy_excess_kev_cm2(45.0, 120.0) == pytest.approx(-75.0)

    @pytest.mark.parametrize(
        ("k_obs", "k_base", "match"),
        [
            (0.0, 100.0, "k_obs_kev_cm2"),
            (-5.0, 100.0, "k_obs_kev_cm2"),
            (True, 100.0, "k_obs_kev_cm2"),
            (100.0, 0.0, "k_baseline_kev_cm2"),
            (100.0, math.inf, "k_baseline_kev_cm2"),
            (100.0, False, "k_baseline_kev_cm2"),
        ],
    )
    def test_invalid_inputs_rejected(
        self, k_obs: Any, k_base: Any, match: str
    ) -> None:
        with pytest.raises(ValueError, match=match):
            entropy_excess_kev_cm2(k_obs, k_base)


# ---------------------------------------------------------------------------
# Frozen dataclasses and composite builders
# ---------------------------------------------------------------------------


class TestDataclassesAndBuilders:
    """Tests for Cavagnolo09EntropyProfile, ClusterEntropyProfileSample, and summary."""

    def test_cavagnolo_profile_dataclass_immutable_and_consistent(self) -> None:
        prof = Cavagnolo09EntropyProfile(k0_kev_cm2=18.0, k100_kev_cm2=142.0)
        assert prof.alpha == CAVAGNOLO09_DEFAULT_ALPHA
        assert prof.core_class() == "strong_cool_core"
        assert prof.entropy_at_kpc(0.0) == 18.0
        assert prof.entropy_at_kpc(CAVAGNOLO09_R_PIVOT_KPC) == 160.0
        with pytest.raises(FrozenInstanceError):
            prof.k0_kev_cm2 = 50.0  # type: ignore[misc]

    def test_evaluate_entropy_profile_sample(self) -> None:
        k500 = voit05_baseline_entropy_k500_kev_cm2(5.0e14)
        sample = evaluate_entropy_profile_sample(
            r_kpc=100.0,
            r500_kpc=1100.0,
            k0_kev_cm2=150.0,
            k100_kev_cm2=130.0,
            k500_kev_cm2=k500,
        )
        assert isinstance(sample, ClusterEntropyProfileSample)
        assert sample.r_over_r500 == pytest.approx(100.0 / 1100.0)
        assert sample.k_obs_kev_cm2 == 280.0
        assert sample.entropy_excess_kev_cm2 == pytest.approx(
            sample.k_obs_kev_cm2 - sample.k_baseline_kev_cm2
        )
        assert sample.entropy_ratio == pytest.approx(
            sample.k_obs_kev_cm2 / sample.k_baseline_kev_cm2
        )
        # Non-cool-core cluster at r ~ 0.09 R_500 shows strong positive feedback excess.
        assert sample.entropy_excess_kev_cm2 > 0.0

    def test_summarize_cluster_entropy_with_and_without_cooling_flow(self) -> None:
        summary_no_cf = summarize_cluster_entropy(
            m500_msun=6.0e14,
            r500_kpc=1200.0,
            k0_kev_cm2=220.0,
            k100_kev_cm2=140.0,
            redshift=0.2,
        )
        assert isinstance(summary_no_cf, ClusterEntropySummary)
        assert summary_no_cf.core_class == "non_cool_core"
        assert summary_no_cf.classical_mdot_msun_yr is None
        assert summary_no_cf.l_cool_erg_s is None
        assert summary_no_cf.temp_kev is None

        summary_cf = summarize_cluster_entropy(
            m500_msun=6.0e14,
            r500_kpc=1200.0,
            k0_kev_cm2=15.0,
            k100_kev_cm2=135.0,
            redshift=0.2,
            l_cool_erg_s=4.0e44,
            temp_kev=4.5,
            mu=DEFAULT_MU_ICM,
            f_baryon=DEFAULT_F_BARYON,
            h0_kms_mpc=DEFAULT_H0_KMS_MPC,
            omega_m=DEFAULT_OMEGA_M,
            omega_lambda=DEFAULT_OMEGA_LAMBDA,
        )
        assert summary_cf.core_class == "strong_cool_core"
        assert summary_cf.classical_mdot_msun_yr is not None
        assert 300.0 < summary_cf.classical_mdot_msun_yr < 400.0

    def test_summarize_rejects_partial_cooling_flow_arguments(self) -> None:
        with pytest.raises(ValueError, match="l_cool_erg_s and temp_kev"):
            summarize_cluster_entropy(
                m500_msun=5.0e14,
                r500_kpc=1100.0,
                k0_kev_cm2=20.0,
                k100_kev_cm2=130.0,
                l_cool_erg_s=2.0e44,
            )

    def test_summary_dataclass_rejects_invalid_core_class(self) -> None:
        sample = evaluate_entropy_profile_sample(
            100.0, 1000.0, 20.0, 130.0, 300.0
        )
        with pytest.raises(ValueError, match="core_class"):
            ClusterEntropySummary(
                m500_msun=5.0e14,
                redshift=0.0,
                k0_kev_cm2=20.0,
                k100_kev_cm2=130.0,
                alpha=1.1,
                core_class="super_cool_core",
                k500_kev_cm2=300.0,
                r500_kpc=1000.0,
                sample_at_r_ref=sample,
            )
