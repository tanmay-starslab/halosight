"""Unit tests for cgs_client.galaxy_cosmic_ray_spallation."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_ray_spallation import (
    BE10_HALF_LIFE_MYR,
    BE10_MEAN_LIFETIME_MYR,
    C_CM_S,
    DEFAULT_DELTA,
    DEFAULT_MU_H,
    DEFAULT_R0_GV,
    DEFAULT_X0_G_CM2,
    DEFAULT_X_PROD_G_CM2,
    DEFAULT_X_SPALL_SEC_G_CM2,
    KPC_CM,
    M_P_G,
    MYR_S,
    Be10ClockSummary,
    CosmicRayHaloSummary,
    LeakyBoxSpallationModel,
    be10_clock_summary,
    be10_surviving_fraction,
    cosmic_ray_spallation_summary,
    cr_escape_grammage_g_cm2,
    cr_halo_half_height_kpc,
    cr_residence_time_myr,
    leaky_box_secondary_to_primary_ratio,
    leaky_box_spallation_model,
    tau_esc_from_be10_fraction_myr,
)


class TestConstants:
    def test_be10_mean_lifetime_matches_half_life(self) -> None:
        expected = BE10_HALF_LIFE_MYR / math.log(2.0)
        assert math.isclose(BE10_MEAN_LIFETIME_MYR, expected, rel_tol=1e-4)

    def test_physical_constants_positive_and_exact_scale(self) -> None:
        assert C_CM_S == pytest.approx(2.99792458e10, rel=1e-12)
        assert M_P_G == pytest.approx(1.67262192369e-24, rel=1e-12)
        assert MYR_S == pytest.approx(3.15576e13, rel=1e-12)
        assert KPC_CM == pytest.approx(3.0856775814913673e21, rel=1e-12)


class TestEscapeGrammage:
    def test_exact_normalization_at_reference_rigidity(self) -> None:
        assert cr_escape_grammage_g_cm2(DEFAULT_R0_GV) == DEFAULT_X0_G_CM2
        assert cr_escape_grammage_g_cm2(
            DEFAULT_R0_GV * 2.0
        ) == pytest.approx(DEFAULT_X0_G_CM2 * (2.0 ** (-DEFAULT_DELTA)), rel=1e-12)
        assert cr_escape_grammage_g_cm2(10.0, x0_g_cm2=8.5, r0_gv=10.0, delta=0.5) == 8.5

    def test_zero_delta_is_rigidity_independent(self) -> None:
        assert cr_escape_grammage_g_cm2(1.0, x0_g_cm2=12.0, r0_gv=4.0, delta=0.0) == 12.0
        assert cr_escape_grammage_g_cm2(500.0, x0_g_cm2=12.0, r0_gv=4.0, delta=0.0) == 12.0

    def test_strictly_decreasing_with_rigidity(self) -> None:
        rigidities = [1.0, 4.0, 10.0, 50.0, 200.0, 1000.0]
        grammages = [cr_escape_grammage_g_cm2(r) for r in rigidities]
        for low_r_val, high_r_val in zip(grammages, grammages[1:]):
            assert low_r_val > high_r_val

    def test_power_law_scaling(self) -> None:
        r1 = 10.0
        factor = 8.0
        delta = 1.0 / 3.0
        x1 = cr_escape_grammage_g_cm2(r1, delta=delta)
        x2 = cr_escape_grammage_g_cm2(factor * r1, delta=delta)
        assert x2 / x1 == pytest.approx(factor ** (-delta), rel=1e-12)


class TestLeakyBoxSecondaryToPrimary:
    def test_exact_half_saturation_at_x_esc_equals_x_spall(self) -> None:
        ratio = leaky_box_secondary_to_primary_ratio(
            DEFAULT_X_SPALL_SEC_G_CM2,
            x_prod_g_cm2=DEFAULT_X_PROD_G_CM2,
            x_spall_sec_g_cm2=DEFAULT_X_SPALL_SEC_G_CM2,
        )
        expected = 0.5 * (DEFAULT_X_SPALL_SEC_G_CM2 / DEFAULT_X_PROD_G_CM2)
        assert ratio == pytest.approx(expected, rel=1e-12)

    def test_linear_regime_at_high_rigidity_small_grammage(self) -> None:
        x_esc = 1.0e-4
        ratio = leaky_box_secondary_to_primary_ratio(
            x_esc, x_prod_g_cm2=35.0, x_spall_sec_g_cm2=10.0
        )
        assert ratio == pytest.approx(x_esc / 35.0, rel=1e-4)

    def test_saturation_at_high_grammage_without_overflow(self) -> None:
        asymp = DEFAULT_X_SPALL_SEC_G_CM2 / DEFAULT_X_PROD_G_CM2
        r_large = leaky_box_secondary_to_primary_ratio(1.0e8)
        r_huge = leaky_box_secondary_to_primary_ratio(1.0e300)
        assert r_large == pytest.approx(asymp, rel=1e-6)
        assert r_huge == pytest.approx(asymp, rel=1e-12)
        assert r_large < asymp

    def test_monotonically_increasing_with_grammage(self) -> None:
        grammages = [0.1, 1.0, 5.0, 10.0, 50.0, 500.0]
        ratios = [leaky_box_secondary_to_primary_ratio(x) for x in grammages]
        for r_low, r_high in zip(ratios, ratios[1:]):
            assert r_low < r_high


class TestResidenceTime:
    def test_milky_way_fiducial_residence_time(self) -> None:
        tau_myr = cr_residence_time_myr(10.0, 0.3, beta_v_c=1.0, mu_h=DEFAULT_MU_H)
        assert 15.0 <= tau_myr <= 20.0
        assert tau_myr == pytest.approx(15.0462, rel=1e-3)

    def test_residence_time_scalings(self) -> None:
        base = cr_residence_time_myr(10.0, 0.3, beta_v_c=1.0, mu_h=1.4)
        assert cr_residence_time_myr(20.0, 0.3) == pytest.approx(2.0 * base, rel=1e-12)
        assert cr_residence_time_myr(10.0, 0.6) == pytest.approx(0.5 * base, rel=1e-12)
        assert cr_residence_time_myr(10.0, 0.3, beta_v_c=0.5) == pytest.approx(
            2.0 * base, rel=1e-12
        )
        assert cr_residence_time_myr(10.0, 0.3, mu_h=2.8) == pytest.approx(
            0.5 * base, rel=1e-12
        )


class TestBe10Clock:
    def test_half_survival_when_tau_esc_equals_dilated_lifetime(self) -> None:
        gamma = 3.5
        tau_esc = gamma * BE10_MEAN_LIFETIME_MYR
        assert be10_surviving_fraction(tau_esc, lorentz_gamma=gamma) == pytest.approx(
            0.5, rel=1e-12
        )

    @pytest.mark.parametrize(
        ("tau_esc", "gamma", "tau_dec"),
        [
            (0.1, 1.0, 2.001),
            (2.001, 1.0, 2.001),
            (15.0, 1.0, 2.001),
            (15.0, 4.0, 2.001),
            (100.0, 10.0, 1.5),
        ],
    )
    def test_exact_round_trip_inversion(
        self, tau_esc: float, gamma: float, tau_dec: float
    ) -> None:
        f_surv = be10_surviving_fraction(
            tau_esc, lorentz_gamma=gamma, tau_decay_rest_myr=tau_dec
        )
        assert 0.0 < f_surv < 1.0
        recovered = tau_esc_from_be10_fraction_myr(
            f_surv, lorentz_gamma=gamma, tau_decay_rest_myr=tau_dec
        )
        assert recovered == pytest.approx(tau_esc, rel=1e-12)

    def test_monotonicity_in_tau_and_lorentz_gamma(self) -> None:
        f_short = be10_surviving_fraction(5.0)
        f_long = be10_surviving_fraction(25.0)
        assert f_short > f_long

        f_rest = be10_surviving_fraction(15.0, lorentz_gamma=1.0)
        f_rel = be10_surviving_fraction(15.0, lorentz_gamma=5.0)
        assert f_rel > f_rest


class TestHaloHalfHeight:
    def test_milky_way_fiducial_halo_height(self) -> None:
        h_kpc = cr_halo_half_height_kpc(
            grammage_g_cm2=10.0,
            sigma_gas_disk_g_cm2=2.0e-3,
            diffusion_cm2_s=3.0e28,
            beta_v_c=1.0,
        )
        assert 3.0 <= h_kpc <= 6.0
        assert h_kpc == pytest.approx(3.2430, rel=1e-3)

    def test_grammage_halo_consistency(self) -> None:
        x_esc = 8.4
        sigma_gas = 2.5e-3
        diffusion = 4.2e28
        beta = 0.85
        h_kpc = cr_halo_half_height_kpc(x_esc, sigma_gas, diffusion, beta_v_c=beta)
        reconstructed_x = (sigma_gas * beta * C_CM_S * (h_kpc * KPC_CM)) / (2.0 * diffusion)
        assert reconstructed_x == pytest.approx(x_esc, rel=1e-12)


class TestDataclassesAndSummaries:
    def test_leaky_box_spallation_model_bundle(self) -> None:
        model = leaky_box_spallation_model(20.0)
        assert isinstance(model, LeakyBoxSpallationModel)
        assert model.x_esc_g_cm2 == pytest.approx(cr_escape_grammage_g_cm2(20.0), rel=1e-12)
        assert model.secondary_to_primary == pytest.approx(
            leaky_box_secondary_to_primary_ratio(model.x_esc_g_cm2), rel=1e-12
        )
        with pytest.raises(FrozenInstanceError):
            model.rigidity_gv = 1.0  # type: ignore[misc]

    def test_be10_clock_summary_bundle(self) -> None:
        clock = be10_clock_summary(15.0, lorentz_gamma=2.0)
        assert isinstance(clock, Be10ClockSummary)
        assert clock.effective_decay_time_myr == pytest.approx(
            2.0 * BE10_MEAN_LIFETIME_MYR, rel=1e-12
        )
        assert clock.surviving_fraction == pytest.approx(
            be10_surviving_fraction(15.0, lorentz_gamma=2.0), rel=1e-12
        )
        with pytest.raises(FrozenInstanceError):
            clock.tau_esc_myr = 10.0  # type: ignore[misc]

    def test_cosmic_ray_spallation_summary_bundle(self) -> None:
        summary = cosmic_ray_spallation_summary(
            rigidity_gv=4.0,
            mean_n_h_cm3=0.3,
            sigma_gas_disk_g_cm2=2.0e-3,
            diffusion_cm2_s=3.0e28,
        )
        assert isinstance(summary, CosmicRayHaloSummary)
        assert summary.x_esc_g_cm2 == 10.0
        assert 15.0 <= summary.tau_esc_myr <= 20.0
        assert 3.0 <= summary.halo_half_height_kpc <= 6.0
        assert 0.0 < summary.be10_surviving_fraction < 1.0
        with pytest.raises(FrozenInstanceError):
            summary.halo_half_height_kpc = 5.0  # type: ignore[misc]

    def test_dataclass_direct_validation_rejects_bad_values(self) -> None:
        with pytest.raises(ValueError):
            Be10ClockSummary(
                tau_esc_myr=10.0,
                surviving_fraction=1.2,
                lorentz_gamma=1.0,
                tau_decay_rest_myr=2.001,
                effective_decay_time_myr=2.001,
            )
        with pytest.raises(ValueError):
            LeakyBoxSpallationModel(
                rigidity_gv=4.0,
                x_esc_g_cm2=10.0,
                secondary_to_primary=0.14,
                x0_g_cm2=10.0,
                r0_gv=4.0,
                delta=-0.1,
                x_prod_g_cm2=35.0,
                x_spall_sec_g_cm2=10.0,
            )
        with pytest.raises(ValueError):
            CosmicRayHaloSummary(
                rigidity_gv=4.0,
                x_esc_g_cm2=10.0,
                secondary_to_primary=0.14,
                tau_esc_myr=15.0,
                be10_surviving_fraction=0.0,
                halo_half_height_kpc=3.24,
                mean_n_h_cm3=0.3,
                sigma_gas_disk_g_cm2=2e-3,
                diffusion_cm2_s=3e28,
                beta_v_c=1.0,
                lorentz_gamma=1.0,
            )


class TestInputValidation:
    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1"])
    def test_rejects_invalid_positive_inputs(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            cr_escape_grammage_g_cm2(bad)
        with pytest.raises(ValueError):
            cr_escape_grammage_g_cm2(4.0, x0_g_cm2=bad)
        with pytest.raises(ValueError):
            cr_escape_grammage_g_cm2(4.0, r0_gv=bad)
        with pytest.raises(ValueError):
            leaky_box_secondary_to_primary_ratio(bad)
        with pytest.raises(ValueError):
            leaky_box_secondary_to_primary_ratio(10.0, x_prod_g_cm2=bad)
        with pytest.raises(ValueError):
            leaky_box_secondary_to_primary_ratio(10.0, x_spall_sec_g_cm2=bad)
        with pytest.raises(ValueError):
            cr_residence_time_myr(bad, 0.3)
        with pytest.raises(ValueError):
            cr_residence_time_myr(10.0, bad)
        with pytest.raises(ValueError):
            cr_residence_time_myr(10.0, 0.3, mu_h=bad)
        with pytest.raises(ValueError):
            be10_surviving_fraction(bad)
        with pytest.raises(ValueError):
            be10_surviving_fraction(15.0, tau_decay_rest_myr=bad)
        with pytest.raises(ValueError):
            tau_esc_from_be10_fraction_myr(0.5, tau_decay_rest_myr=bad)
        with pytest.raises(ValueError):
            cr_halo_half_height_kpc(bad, 2e-3, 3e28)
        with pytest.raises(ValueError):
            cr_halo_half_height_kpc(10.0, bad, 3e28)
        with pytest.raises(ValueError):
            cr_halo_half_height_kpc(10.0, 2e-3, bad)

    @pytest.mark.parametrize("bad_delta", [-0.01, -1.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_delta(self, bad_delta: Any) -> None:
        with pytest.raises(ValueError):
            cr_escape_grammage_g_cm2(10.0, delta=bad_delta)

    @pytest.mark.parametrize("bad_beta", [0.0, -0.5, 1.0001, 2.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_beta(self, bad_beta: Any) -> None:
        with pytest.raises(ValueError):
            cr_residence_time_myr(10.0, 0.3, beta_v_c=bad_beta)
        with pytest.raises(ValueError):
            cr_halo_half_height_kpc(10.0, 2e-3, 3e28, beta_v_c=bad_beta)

    @pytest.mark.parametrize("bad_gamma", [0.999, 0.0, -2.0, math.nan, math.inf, True, False])
    def test_rejects_invalid_lorentz_gamma(self, bad_gamma: Any) -> None:
        with pytest.raises(ValueError):
            be10_surviving_fraction(15.0, lorentz_gamma=bad_gamma)
        with pytest.raises(ValueError):
            tau_esc_from_be10_fraction_myr(0.5, lorentz_gamma=bad_gamma)

    @pytest.mark.parametrize("bad_f", [0.0, 1.0, -0.1, 1.1, math.nan, math.inf, True, False])
    def test_rejects_invalid_f_surv_for_inverse(self, bad_f: Any) -> None:
        with pytest.raises(ValueError):
            tau_esc_from_be10_fraction_myr(bad_f)
