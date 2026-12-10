"""Unit tests for cgs_client.gravitational_lensing_time_delays."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.gravitational_lensing_time_delays import (
    ARCSEC_PER_RAD,
    C_CM_S,
    MPC_CM,
    RAD_PER_ARCSEC,
    SECONDS_PER_DAY,
    PointMassLensingSummary,
    SISTimeDelaySummary,
    mass_sheet_transformed_h0,
    point_mass_fermat_potential_arcsec2,
    point_mass_image_positions_arcsec,
    point_mass_lensing_summary,
    point_mass_magnifications,
    point_mass_time_delay_days,
    sis_fermat_potential_arcsec2,
    sis_two_image_summary,
    sis_two_image_time_delay_days,
    time_delay_days_from_fermat,
    time_delay_distance_mpc,
)


class TestTimeDelayDistance:
    """Tests for Refsdal (1964) time-delay distance D_dt."""

    def test_exact_formula_and_h0_scaling(self) -> None:
        z_d = 0.295
        d_d = 910.0
        d_s = 1480.0
        d_ds = 780.0
        expected = (1.0 + z_d) * d_d * d_s / d_ds
        d_dt = time_delay_distance_mpc(z_d, d_d, d_s, d_ds)
        assert math.isclose(d_dt, expected, rel_tol=1e-15)

        # Scaling all angular-diameter distances by 2 (halving H_0) doubles D_dt.
        d_dt_scaled = time_delay_distance_mpc(z_d, 2.0 * d_d, 2.0 * d_s, 2.0 * d_ds)
        assert math.isclose(d_dt_scaled, 2.0 * d_dt, rel_tol=1e-15)

    def test_zero_lens_redshift_allowed(self) -> None:
        d_dt = time_delay_distance_mpc(0.0, 100.0, 200.0, 100.0)
        assert math.isclose(d_dt, 200.0, rel_tol=1e-15)

    @pytest.mark.parametrize(
        ("z_lens", "d_d", "d_s", "d_ds"),
        [
            (-0.01, 500.0, 1000.0, 600.0),
            (0.3, 0.0, 1000.0, 600.0),
            (0.3, -500.0, 1000.0, 600.0),
            (0.3, 500.0, 0.0, 600.0),
            (0.3, 500.0, 1000.0, -10.0),
            (math.nan, 500.0, 1000.0, 600.0),
            (0.3, math.inf, 1000.0, 600.0),
            (True, 500.0, 1000.0, 600.0),
            (0.3, True, 1000.0, 600.0),
            (0.3, 500.0, False, 600.0),
            (0.3, 500.0, 1000.0, "600"),
        ],
    )
    def test_invalid_inputs_raise(
        self,
        z_lens: object,
        d_d: object,
        d_s: object,
        d_ds: object,
    ) -> None:
        with pytest.raises(ValueError):
            time_delay_distance_mpc(z_lens, d_d, d_s, d_ds)  # type: ignore[arg-type]


class TestTimeDelayDaysFromFermat:
    """Tests for Fermat potential to arrival time delay conversion."""

    def test_canonical_1000_mpc_1_arcsec2_benchmark(self) -> None:
        dt_days = time_delay_days_from_fermat(1000.0, 1.0)
        expected = (1000.0 * MPC_CM / (C_CM_S * SECONDS_PER_DAY)) * (RAD_PER_ARCSEC**2)
        assert math.isclose(dt_days, expected, rel_tol=1e-15)
        assert math.isclose(dt_days, 28.000503, rel_tol=1e-6)
        assert math.isclose(ARCSEC_PER_RAD * RAD_PER_ARCSEC, 1.0, rel_tol=1e-15)

    def test_zero_and_signed_antisymmetry(self) -> None:
        assert time_delay_days_from_fermat(2500.0, 0.0) == 0.0
        pos = time_delay_days_from_fermat(2500.0, 1.75)
        neg = time_delay_days_from_fermat(2500.0, -1.75)
        assert math.isclose(pos, -neg, rel_tol=1e-15)
        assert pos > 0.0

    @pytest.mark.parametrize(
        ("d_dt", "delta_phi"),
        [
            (0.0, 1.0),
            (-100.0, 1.0),
            (math.nan, 1.0),
            (1000.0, math.inf),
            (1000.0, -math.inf),
            (True, 1.0),
            (1000.0, False),
        ],
    )
    def test_invalid_inputs_raise(self, d_dt: object, delta_phi: object) -> None:
        with pytest.raises(ValueError):
            time_delay_days_from_fermat(d_dt, delta_phi)  # type: ignore[arg-type]


class TestSISTimeDelays:
    """Tests for Singular Isothermal Sphere Fermat potential and two-image time delay."""

    def test_sis_fermat_potential_values_and_stationarity(self) -> None:
        theta_e = 1.4
        beta = 0.35
        theta_plus = theta_e + beta
        theta_minus = beta - theta_e

        # Check explicit formula
        assert math.isclose(
            sis_fermat_potential_arcsec2(theta_plus, beta, theta_e),
            -0.5 * theta_e**2 - theta_e * beta,
            rel_tol=1e-15,
        )
        assert math.isclose(
            sis_fermat_potential_arcsec2(theta_minus, beta, theta_e),
            -0.5 * theta_e**2 + theta_e * beta,
            rel_tol=1e-15,
        )

        # Verify d(phi)/d(theta) == 0 at both images via central finite differences
        eps = 1e-6
        for theta_img in (theta_plus, theta_minus):
            dphi_dtheta = (
                sis_fermat_potential_arcsec2(theta_img + eps, beta, theta_e)
                - sis_fermat_potential_arcsec2(theta_img - eps, beta, theta_e)
            ) / (2.0 * eps)
            assert abs(dphi_dtheta) < 1e-9

    def test_sis_einstein_ring_exact_zero_delay(self) -> None:
        assert sis_two_image_time_delay_days(3000.0, 0.0, 1.2) == 0.0

    @pytest.mark.parametrize(
        ("d_dt", "beta", "theta_e"),
        [
            (1000.0, 0.1, 1.0),
            (2400.0, 0.42, 1.35),
            (5100.0, 0.999, 1.0),
            (1800.0, 1e-6, 2.5),
        ],
    )
    def test_sis_delay_matches_fermat_potential_difference(
        self,
        d_dt: float,
        beta: float,
        theta_e: float,
    ) -> None:
        theta_plus = theta_e + beta
        theta_minus = beta - theta_e
        phi_plus = sis_fermat_potential_arcsec2(theta_plus, beta, theta_e)
        phi_minus = sis_fermat_potential_arcsec2(theta_minus, beta, theta_e)
        delta_phi = phi_minus - phi_plus

        # Analytic identities: Delta phi = 2 theta_E beta = 0.5 (theta_+^2 - theta_-^2)
        assert math.isclose(delta_phi, 2.0 * theta_e * beta, rel_tol=1e-9)
        assert math.isclose(
            delta_phi,
            0.5 * (theta_plus**2 - theta_minus**2),
            rel_tol=1e-9,
        )

        dt_direct = sis_two_image_time_delay_days(d_dt, beta, theta_e)
        dt_from_phi = time_delay_days_from_fermat(d_dt, delta_phi)
        assert math.isclose(dt_direct, dt_from_phi, rel_tol=1e-9)
        assert dt_direct > 0.0

    def test_sis_summary_frozen_and_consistent(self) -> None:
        summary = sis_two_image_summary(2000.0, 0.3, 1.5)
        assert isinstance(summary, SISTimeDelaySummary)
        assert math.isclose(summary.theta_plus_arcsec, 1.8, rel_tol=1e-15)
        assert math.isclose(summary.theta_minus_arcsec, -1.2, rel_tol=1e-15)
        assert math.isclose(
            summary.phi_minus_arcsec2 - summary.phi_plus_arcsec2,
            summary.delta_fermat_arcsec2,
            rel_tol=1e-14,
        )
        assert math.isclose(
            summary.time_delay_days,
            sis_two_image_time_delay_days(2000.0, 0.3, 1.5),
            rel_tol=1e-15,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.time_delay_days = 0.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        ("d_dt", "beta", "theta_e"),
        [
            (1000.0, -0.1, 1.0),
            (1000.0, 1.0, 1.0),
            (1000.0, 1.2, 1.0),
            (0.0, 0.2, 1.0),
            (1000.0, 0.2, 0.0),
            (1000.0, True, 2.0),
            (1000.0, 0.2, False),
            (1000.0, math.nan, 1.0),
        ],
    )
    def test_sis_invalid_inputs_raise(
        self,
        d_dt: object,
        beta: object,
        theta_e: object,
    ) -> None:
        with pytest.raises(ValueError):
            sis_two_image_time_delay_days(d_dt, beta, theta_e)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sis_two_image_summary(d_dt, beta, theta_e)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        ("theta", "beta", "theta_e"),
        [
            (1.0, 0.2, 0.0),
            (1.0, 0.2, -1.0),
            (math.nan, 0.2, 1.0),
            (True, 0.2, 1.0),
            (1.0, False, 1.0),
        ],
    )
    def test_sis_fermat_invalid_inputs_raise(
        self,
        theta: object,
        beta: object,
        theta_e: object,
    ) -> None:
        with pytest.raises(ValueError):
            sis_fermat_potential_arcsec2(theta, beta, theta_e)  # type: ignore[arg-type]


class TestPointMassLensing:
    """Tests for Schwarzschild point-mass positions, magnifications, and time delays."""

    def test_einstein_ring_positions(self) -> None:
        tp, tm = point_mass_image_positions_arcsec(0.0, 1.25)
        assert math.isclose(tp, 1.25, rel_tol=1e-15)
        assert math.isclose(tm, -1.25, rel_tol=1e-15)

    @pytest.mark.parametrize(
        ("beta", "theta_e"),
        [
            (0.0, 1.0),
            (0.3, 1.2),
            (-0.3, 1.2),
            (1e-7, 1.0),
            (1e6, 1.0),
            (-1e6, 1.0),
        ],
    )
    def test_image_positions_vieta_and_lens_equation(
        self,
        beta: float,
        theta_e: float,
    ) -> None:
        tp, tm = point_mass_image_positions_arcsec(beta, theta_e)
        assert tp > 0.0
        assert tm < 0.0
        # Exact Vieta identities even at |beta| = 1e6 * theta_E
        assert math.isclose(tp * tm, -(theta_e**2), rel_tol=1e-14)
        assert math.isclose(tp + tm, beta, rel_tol=1e-14, abs_tol=1e-15)
        # Lens equation: theta - theta_E^2 / theta == beta
        assert math.isclose(tp - (theta_e**2) / tp, beta, rel_tol=1e-12, abs_tol=1e-12)
        assert math.isclose(tm - (theta_e**2) / tm, beta, rel_tol=1e-12, abs_tol=1e-12)

    def test_image_positions_parity_under_sign_flip(self) -> None:
        tp_pos, tm_pos = point_mass_image_positions_arcsec(0.7, 1.1)
        tp_neg, tm_neg = point_mass_image_positions_arcsec(-0.7, 1.1)
        assert math.isclose(tp_neg, -tm_pos, rel_tol=1e-15)
        assert math.isclose(tm_neg, -tp_pos, rel_tol=1e-15)

    @pytest.mark.parametrize("u", [1e-4, 0.1, 0.5, 1.0, 2.5, 10.0, 1e4])
    def test_magnification_identities_and_asymptotics(self, u: float) -> None:
        theta_e = 1.3
        beta = u * theta_e
        mu_plus, mu_minus = point_mass_magnifications(beta, theta_e)
        assert mu_plus >= 1.0
        if u <= 1e3:
            assert mu_plus > 1.0
        assert mu_minus < 0.0
        # Exact sum identity: mu_+ + mu_- = 1
        assert math.isclose(mu_plus + mu_minus, 1.0, rel_tol=1e-14)
        # Exact total magnification identity: |mu_+| + |mu_-| = (u^2 + 2) / (u sqrt(u^2 + 4))
        expected_total = (u * u + 2.0) / (u * math.sqrt(u * u + 4.0))
        assert math.isclose(abs(mu_plus) + abs(mu_minus), expected_total, rel_tol=1e-14)

    def test_magnification_large_u_cancellation_free(self) -> None:
        # For u = 1e4, mu_- ~ -1/u^4 = -1e-16; naive 0.5 - (...) would yield 0.0.
        u = 1.0e4
        _, mu_minus = point_mass_magnifications(u, 1.0)
        assert math.isclose(mu_minus, -(u**-4), rel_tol=1e-6)

    def test_point_mass_einstein_ring_exact_zero_delay(self) -> None:
        assert point_mass_time_delay_days(2500.0, 0.0, 1.5) == 0.0

    @pytest.mark.parametrize("u", [1e-4, 0.05, 0.5, 1.0, 3.0, 20.0])
    def test_point_mass_delay_matches_fermat_potential_and_log_form(self, u: float) -> None:
        d_dt = 2200.0
        theta_e = 1.15
        beta = u * theta_e
        tp, tm = point_mass_image_positions_arcsec(beta, theta_e)

        phi_plus = point_mass_fermat_potential_arcsec2(tp, beta, theta_e)
        phi_minus = point_mass_fermat_potential_arcsec2(tm, beta, theta_e)
        delta_phi_from_pot = phi_minus - phi_plus

        # Compare against direct logarithmic formula
        sqrt_term = math.sqrt(u * u + 4.0)
        delta_phi_log = (theta_e**2) * (0.5 * u * sqrt_term + math.log((sqrt_term + u) / (sqrt_term - u)))
        assert math.isclose(delta_phi_from_pot, delta_phi_log, rel_tol=1e-11)

        dt_direct = point_mass_time_delay_days(d_dt, beta, theta_e)
        dt_from_pot = time_delay_days_from_fermat(d_dt, delta_phi_from_pot)
        assert math.isclose(dt_direct, dt_from_pot, rel_tol=1e-11)

    def test_point_mass_small_u_matches_sis_leading_order(self) -> None:
        # For u << 1, Delta phi_PM / theta_E^2 = 2 u + u^3 / 12 + O(u^5),
        # matching the SIS delay 2 theta_E beta to O(u^2).
        d_dt = 1500.0
        theta_e = 1.0
        beta = 1e-4
        dt_pm = point_mass_time_delay_days(d_dt, beta, theta_e)
        dt_sis = sis_two_image_time_delay_days(d_dt, beta, theta_e)
        assert math.isclose(dt_pm, dt_sis, rel_tol=1e-8)

    def test_point_mass_summary_frozen_and_consistent(self) -> None:
        summary = point_mass_lensing_summary(1800.0, 0.5, 1.2)
        assert isinstance(summary, PointMassLensingSummary)
        assert math.isclose(summary.mu_plus + summary.mu_minus, 1.0, rel_tol=1e-15)
        assert math.isclose(
            summary.total_magnification,
            abs(summary.mu_plus) + abs(summary.mu_minus),
            rel_tol=1e-15,
        )
        assert math.isclose(
            summary.time_delay_days,
            point_mass_time_delay_days(1800.0, 0.5, 1.2),
            rel_tol=1e-15,
        )
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.mu_plus = 2.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        ("beta", "theta_e"),
        [
            (0.0, 1.0),
            (-0.5, 1.0),
            (0.5, 0.0),
            (0.5, -1.0),
            (True, 1.0),
            (0.5, False),
            (math.nan, 1.0),
        ],
    )
    def test_point_mass_magnifications_invalid_raise(
        self,
        beta: object,
        theta_e: object,
    ) -> None:
        with pytest.raises(ValueError):
            point_mass_magnifications(beta, theta_e)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            point_mass_lensing_summary(1000.0, beta, theta_e)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        ("d_dt", "beta", "theta_e"),
        [
            (0.0, 0.2, 1.0),
            (-100.0, 0.2, 1.0),
            (1000.0, -0.2, 1.0),
            (1000.0, 0.2, 0.0),
            (True, 0.2, 1.0),
            (1000.0, False, 1.0),
            (1000.0, math.inf, 1.0),
        ],
    )
    def test_point_mass_time_delay_invalid_raise(
        self,
        d_dt: object,
        beta: object,
        theta_e: object,
    ) -> None:
        with pytest.raises(ValueError):
            point_mass_time_delay_days(d_dt, beta, theta_e)  # type: ignore[arg-type]

    def test_point_mass_fermat_zero_theta_raises(self) -> None:
        with pytest.raises(ValueError, match="non-zero"):
            point_mass_fermat_potential_arcsec2(0.0, 0.3, 1.0)


class TestMassSheetTransformation:
    """Tests for mass-sheet degeneracy H_0 scaling."""

    def test_mst_identity_and_scaling(self) -> None:
        assert math.isclose(mass_sheet_transformed_h0(73.3, 1.0), 73.3, rel_tol=1e-15)
        assert math.isclose(mass_sheet_transformed_h0(73.3, 0.92), 73.3 * 0.92, rel_tol=1e-15)
        assert math.isclose(mass_sheet_transformed_h0(67.4, 1.08), 67.4 * 1.08, rel_tol=1e-15)

    @pytest.mark.parametrize(
        ("h0", "lam"),
        [
            (0.0, 1.0),
            (-70.0, 1.0),
            (70.0, 0.0),
            (70.0, -0.9),
            (math.nan, 1.0),
            (70.0, math.inf),
            (True, 1.0),
            (70.0, False),
        ],
    )
    def test_mst_invalid_inputs_raise(self, h0: object, lam: object) -> None:
        with pytest.raises(ValueError):
            mass_sheet_transformed_h0(h0, lam)  # type: ignore[arg-type]
