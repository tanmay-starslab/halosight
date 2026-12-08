"""Unit tests for cgs_client.cosmic_time."""

from __future__ import annotations

from collections.abc import Callable
import math
from typing import Any

import pytest

from cgs_client import cosmic_time as ct


class _FakeNumpyBool:
    """Minimal stand-in with __name__ == 'bool_' to test bool-like rejection."""


_FakeNumpyBool.__name__ = "bool_"

# 8-point Gauss-Legendre nodes/weights on [-1, 1] for independent quadrature checks.
_GL8_X: tuple[float, ...] = (
    -0.960_289_856_497_536_3,
    -0.796_666_477_413_626_7,
    -0.525_532_409_916_329,
    -0.183_434_642_495_649_8,
    0.183_434_642_495_649_8,
    0.525_532_409_916_329,
    0.796_666_477_413_626_7,
    0.960_289_856_497_536_3,
)
_GL8_W: tuple[float, ...] = (
    0.101_228_536_290_376_26,
    0.222_381_034_453_374_47,
    0.313_706_645_877_887_3,
    0.362_683_783_378_362,
    0.362_683_783_378_362,
    0.313_706_645_877_887_3,
    0.222_381_034_453_374_47,
    0.101_228_536_290_376_26,
)


def _quad_composite_gl8(
    func: Callable[[float], float],
    a: float,
    b: float,
    n_panels: int = 64,
) -> float:
    """Independent composite 8-point Gauss-Legendre quadrature on [a, b]."""
    h = (b - a) / n_panels
    total = 0.0
    for i in range(n_panels):
        x0 = a + i * h
        x1 = x0 + h
        mid = 0.5 * (x0 + x1)
        half = 0.5 * h
        panel_sum = 0.0
        for xi, wi in zip(_GL8_X, _GL8_W):
            panel_sum += wi * float(func(mid + half * xi))
        total += half * panel_sum
    return total


def _numerical_lookback_gyr(
    z: float,
    *,
    h0: float = ct.DEFAULT_H0_KMS_MPC,
    om: float = ct.DEFAULT_OMEGA_M,
    ol: float = ct.DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Numerical lookback time integral t_H * int_0^z dz' / ((1+z') E(z'))."""
    t_h = ct.hubble_time_gyr(h0_kms_mpc=h0)
    # Substitute u = ln(1 + z') so dz' / (1 + z') = du, smoothing high-z integrand.
    def integrand(u: float) -> float:
        e_z = math.sqrt(om * math.exp(3.0 * u) + ol)
        return 1.0 / e_z

    return t_h * _quad_composite_gl8(integrand, 0.0, math.log1p(z), n_panels=64)


def _numerical_cosmic_age_gyr(
    z: float,
    *,
    h0: float = ct.DEFAULT_H0_KMS_MPC,
    om: float = ct.DEFAULT_OMEGA_M,
    ol: float = ct.DEFAULT_OMEGA_LAMBDA,
) -> float:
    """Numerical cosmic age integral via bounded substitution s = (1 + z')^(-1/2)."""
    t_h = ct.hubble_time_gyr(h0_kms_mpc=h0)
    s_hi = 1.0 / math.sqrt(1.0 + z)

    # z' = s^(-2) - 1 => dz' / ((1+z') E(z')) = 2 s^2 ds / sqrt(om + ol s^6).
    def integrand(s: float) -> float:
        s2 = s * s
        return (2.0 * s2) / math.sqrt(om + ol * s2 * s2 * s2)

    return t_h * _quad_composite_gl8(integrand, 0.0, s_hi, n_panels=64)


class TestHubbleTime:
    """Tests for hubble_time_gyr."""

    def test_planck18_default(self) -> None:
        t_h = ct.hubble_time_gyr()
        assert 14.45 < t_h < 14.46
        assert math.isclose(t_h, 14.451_555_153_4, rel_tol=1.0e-9)

    def test_inverse_h0_scaling(self) -> None:
        t_h100 = ct.hubble_time_gyr(h0_kms_mpc=100.0)
        assert math.isclose(t_h100, 9.777_922_216_8, rel_tol=1.0e-9)
        t_h50 = ct.hubble_time_gyr(h0_kms_mpc=50.0)
        assert math.isclose(t_h50, 2.0 * t_h100, rel_tol=1.0e-14)


class TestLookbackAndCosmicAge:
    """Tests for lookback_time_gyr and cosmic_age_gyr."""

    def test_planck18_present_age(self) -> None:
        t0 = ct.cosmic_age_gyr(0.0)
        assert 13.79 < t0 < 13.80
        assert math.isclose(t0, 13.791_501_026_4, rel_tol=1.0e-9)
        assert ct.lookback_time_gyr(0.0) == 0.0

    @pytest.mark.parametrize("z", [0.05, 0.25, 0.5, 1.0, 2.0, 5.0, 10.0, 20.0])
    def test_exact_parity_against_numerical_quadrature(self, z: float) -> None:
        tl_exact = ct.lookback_time_gyr(z)
        tl_quad = _numerical_lookback_gyr(z)
        assert math.isclose(tl_exact, tl_quad, rel_tol=1.0e-11, abs_tol=1.0e-12)

        age_exact = ct.cosmic_age_gyr(z)
        age_quad = _numerical_cosmic_age_gyr(z)
        assert math.isclose(age_exact, age_quad, rel_tol=1.0e-11, abs_tol=1.0e-12)

    @pytest.mark.parametrize(
        "z",
        [0.0, 1.0e-10, 0.01, 0.2, 0.5, 1.0, 2.0, 3.5, 6.0, 10.0, 15.0, 20.0],
    )
    def test_age_plus_lookback_equals_present_age(self, z: float) -> None:
        t0 = ct.cosmic_age_gyr(0.0)
        tz = ct.cosmic_age_gyr(z)
        tl = ct.lookback_time_gyr(z)
        assert math.isclose(tz + tl, t0, rel_tol=1.0e-14, abs_tol=1.0e-14)

    def test_small_z_taylor_no_cancellation(self) -> None:
        z_tiny = 1.0e-10
        t_h = ct.hubble_time_gyr()
        tl = ct.lookback_time_gyr(z_tiny)
        # To first order t_L(z) = t_H * z / E(0) = t_H * z.
        assert math.isclose(tl, t_h * z_tiny, rel_tol=1.0e-9)

    def test_einstein_de_sitter_exact(self) -> None:
        t_h = ct.hubble_time_gyr()
        assert math.isclose(
            ct.cosmic_age_gyr(0.0, omega_m=1.0, omega_lambda=0.0),
            (2.0 / 3.0) * t_h,
            rel_tol=1.0e-14,
        )
        for z in [0.0, 1.0e-9, 0.5, 1.0, 3.0, 10.0]:
            expected_age = (2.0 / 3.0) * t_h * math.pow(1.0 + z, -1.5)
            expected_tl = (2.0 / 3.0) * t_h * (1.0 - math.pow(1.0 + z, -1.5))
            age = ct.cosmic_age_gyr(z, omega_m=1.0, omega_lambda=0.0)
            tl = ct.lookback_time_gyr(z, omega_m=1.0, omega_lambda=0.0)
            assert math.isclose(age, expected_age, rel_tol=1.0e-14, abs_tol=1.0e-15)
            if z > 1.0e-6:
                assert math.isclose(tl, expected_tl, rel_tol=1.0e-14, abs_tol=1.0e-15)
            else:
                assert math.isclose(tl, t_h * z, rel_tol=1.0e-8)
            assert math.isclose(age + tl, (2.0 / 3.0) * t_h, rel_tol=1.0e-14)

    def test_de_sitter_exact(self) -> None:
        t_h = ct.hubble_time_gyr()
        for z in [0.0, 1.0e-9, 0.5, 2.0, 10.0]:
            expected_tl = t_h * math.log1p(z)
            tl = ct.lookback_time_gyr(z, omega_m=0.0, omega_lambda=1.0)
            assert math.isclose(tl, expected_tl, rel_tol=1.0e-14, abs_tol=1.0e-15)

        with pytest.raises(ValueError, match="omega_m > 0"):
            ct.cosmic_age_gyr(0.0, omega_m=0.0, omega_lambda=1.0)

    def test_monotonicity_and_extreme_high_z(self) -> None:
        redshifts = [0.0, 0.2, 0.5, 1.0, 3.0, 10.0, 100.0, 1000.0]
        ages = [ct.cosmic_age_gyr(z) for z in redshifts]
        lookbacks = [ct.lookback_time_gyr(z) for z in redshifts]
        for i in range(len(redshifts) - 1):
            assert ages[i] > ages[i + 1] > 0.0
            assert lookbacks[i] < lookbacks[i + 1]

        # Extreme high-z must not overflow; age -> 0 and lookback -> t(0).
        t0 = ct.cosmic_age_gyr(0.0)
        assert ct.cosmic_age_gyr(1.0e250) == 0.0
        assert math.isclose(ct.lookback_time_gyr(1.0e250), t0, rel_tol=1.0e-14)


class TestTimeBetweenRedshifts:
    """Tests for time_between_redshifts_gyr."""

    @pytest.mark.parametrize(
        ("z_low", "z_high"),
        [(0.0, 0.0), (0.0, 1.0), (0.5, 2.0), (1.0, 6.0), (2.0, 20.0)],
    )
    def test_matches_age_and_lookback_differences(self, z_low: float, z_high: float) -> None:
        dt = ct.time_between_redshifts_gyr(z_low, z_high)
        dt_age = ct.cosmic_age_gyr(z_low) - ct.cosmic_age_gyr(z_high)
        dt_tl = ct.lookback_time_gyr(z_high) - ct.lookback_time_gyr(z_low)
        assert math.isclose(dt, dt_age, rel_tol=1.0e-14, abs_tol=1.0e-14)
        assert math.isclose(dt, dt_tl, rel_tol=1.0e-14, abs_tol=1.0e-14)

    def test_additivity_and_tiny_interval(self) -> None:
        dt_01 = ct.time_between_redshifts_gyr(0.2, 1.5)
        dt_12 = ct.time_between_redshifts_gyr(1.5, 5.0)
        dt_02 = ct.time_between_redshifts_gyr(0.2, 5.0)
        assert math.isclose(dt_01 + dt_12, dt_02, rel_tol=1.0e-14)

        # Tiny interval dt ~= t_H * dz / ((1 + z) E(z)); use exact binary power dz.
        z0 = 1.0
        dz = math.ldexp(1.0, -32)
        e_z0 = math.sqrt(ct.DEFAULT_OMEGA_M * (1.0 + z0) ** 3 + ct.DEFAULT_OMEGA_LAMBDA)
        expected = ct.hubble_time_gyr() * dz / ((1.0 + z0) * e_z0)
        got = ct.time_between_redshifts_gyr(z0, z0 + dz)
        assert math.isclose(got, expected, rel_tol=1.0e-8)

    def test_limiting_cosmologies(self) -> None:
        t_h = ct.hubble_time_gyr()
        # Einstein-de Sitter.
        dt_eds = ct.time_between_redshifts_gyr(1.0, 3.0, omega_m=1.0, omega_lambda=0.0)
        expected_eds = (2.0 / 3.0) * t_h * (math.pow(2.0, -1.5) - math.pow(4.0, -1.5))
        assert math.isclose(dt_eds, expected_eds, rel_tol=1.0e-14)

        # Pure de Sitter (finite elapsed time even without a Big Bang).
        dt_ds = ct.time_between_redshifts_gyr(1.0, 3.0, omega_m=0.0, omega_lambda=1.0)
        expected_ds = t_h * math.log(4.0 / 2.0)
        assert math.isclose(dt_ds, expected_ds, rel_tol=1.0e-14)

    def test_extreme_high_z_interval_no_premature_underflow(self) -> None:
        dt = ct.time_between_redshifts_gyr(1.0e110, 2.0e110)
        dt_age = ct.cosmic_age_gyr(1.0e110) - ct.cosmic_age_gyr(2.0e110)
        assert dt > 0.0
        assert math.isclose(dt, dt_age, rel_tol=1.0e-14)


class TestSandageLoebDrift:
    """Tests for sandage_loeb_velocity_drift_cm_s_decade."""

    def test_zero_at_z0_and_sign_flip_in_lcdm(self) -> None:
        assert ct.sandage_loeb_velocity_drift_cm_s_decade(0.0) == 0.0

        # Positive acceleration at low z (z = 0.5).
        dv_low = ct.sandage_loeb_velocity_drift_cm_s_decade(0.5)
        assert dv_low > 0.0
        assert math.isclose(dv_low, 2.507_89, rel_tol=1.0e-4)

        # Exact zero crossing where E(z) = 1 + z:
        # Omega_m (1+z)^2 - Omega_Lambda (1+z) - Omega_Lambda = 0.
        om = ct.DEFAULT_OMEGA_M
        ol = ct.DEFAULT_OMEGA_LAMBDA
        z_cross = (ol + math.sqrt(ol * ol + 4.0 * om * ol)) / (2.0 * om) - 1.0
        assert 1.9 < z_cross < 2.0
        assert math.isclose(
            ct.sandage_loeb_velocity_drift_cm_s_decade(z_cross),
            0.0,
            abs_tol=1.0e-12,
        )

        # Negative deceleration at high z (z = 4.0).
        dv_high = ct.sandage_loeb_velocity_drift_cm_s_decade(4.0)
        assert dv_high < 0.0
        assert math.isclose(dv_high, -5.356_16, rel_tol=1.0e-4)

    def test_einstein_de_sitter_and_de_sitter_limits(self) -> None:
        c_h0_dec = ct.C_CM_S * (ct.DEFAULT_H0_KMS_MPC / ct.MPC_KM) * ct.DECADE_S
        for z in [0.0, 0.5, 2.0, 5.0]:
            dv_eds = ct.sandage_loeb_velocity_drift_cm_s_decade(
                z, omega_m=1.0, omega_lambda=0.0
            )
            assert math.isclose(dv_eds, c_h0_dec * (1.0 - math.sqrt(1.0 + z)), rel_tol=1.0e-14)
            if z > 0.0:
                assert dv_eds < 0.0

            dv_ds = ct.sandage_loeb_velocity_drift_cm_s_decade(
                z, omega_m=0.0, omega_lambda=1.0
            )
            assert math.isclose(dv_ds, c_h0_dec * (z / (1.0 + z)), rel_tol=1.0e-14)
            if z > 0.0:
                assert dv_ds > 0.0

    def test_linear_h0_scaling_and_high_z_overflow_safety(self) -> None:
        dv_1 = ct.sandage_loeb_velocity_drift_cm_s_decade(3.0, h0_kms_mpc=70.0)
        dv_2 = ct.sandage_loeb_velocity_drift_cm_s_decade(3.0, h0_kms_mpc=140.0)
        assert math.isclose(dv_2, 2.0 * dv_1, rel_tol=1.0e-14)

        # Should not overflow (1+z)^3 even at z = 1e200.
        dv_extreme = ct.sandage_loeb_velocity_drift_cm_s_decade(1.0e200)
        assert math.isfinite(dv_extreme)
        assert dv_extreme < 0.0


class TestValidationGuards:
    """Tests for strict boolean, non-finite, type, sign, and domain validation."""

    @pytest.mark.parametrize(
        "bad_val",
        [True, False, _FakeNumpyBool(), float("nan"), float("inf"), float("-inf"), "1.0", None],
    )
    def test_rejects_bad_h0(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            ct.hubble_time_gyr(h0_kms_mpc=bad_val)

    @pytest.mark.parametrize(
        "bad_z",
        [
            True,
            False,
            _FakeNumpyBool(),
            -0.01,
            float("nan"),
            float("inf"),
            float("-inf"),
            "0.5",
            None,
        ],
    )
    def test_rejects_bad_redshift(self, bad_z: Any) -> None:
        with pytest.raises(ValueError):
            ct.lookback_time_gyr(bad_z)
        with pytest.raises(ValueError):
            ct.cosmic_age_gyr(bad_z)
        with pytest.raises(ValueError):
            ct.sandage_loeb_velocity_drift_cm_s_decade(bad_z)
        with pytest.raises(ValueError):
            ct.time_between_redshifts_gyr(bad_z, 2.0)
        with pytest.raises(ValueError):
            ct.time_between_redshifts_gyr(0.0, bad_z)

    def test_rejects_non_positive_h0_and_invalid_cosmology(self) -> None:
        with pytest.raises(ValueError, match="strictly positive"):
            ct.hubble_time_gyr(h0_kms_mpc=0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            ct.hubble_time_gyr(h0_kms_mpc=-67.66)

        # Negative density parameters.
        with pytest.raises(ValueError, match="non-negative"):
            ct.lookback_time_gyr(1.0, omega_m=-0.1, omega_lambda=1.1)
        with pytest.raises(ValueError, match="non-negative"):
            ct.lookback_time_gyr(1.0, omega_m=1.1, omega_lambda=-0.1)

        # Non-flat cosmology outside tolerance.
        with pytest.raises(ValueError, match="flat Lambda-CDM"):
            ct.lookback_time_gyr(1.0, omega_m=0.3, omega_lambda=0.5)
        with pytest.raises(ValueError, match="flat Lambda-CDM"):
            ct.cosmic_age_gyr(1.0, omega_m=0.5, omega_lambda=0.7)
        with pytest.raises(ValueError, match="flat Lambda-CDM"):
            ct.sandage_loeb_velocity_drift_cm_s_decade(1.0, omega_m=0.2, omega_lambda=0.2)

        # Inverted redshift interval.
        with pytest.raises(ValueError, match="z_low must be <= z_high"):
            ct.time_between_redshifts_gyr(2.0, 1.0)

        # Boolean density parameters.
        with pytest.raises(ValueError):
            ct.lookback_time_gyr(1.0, omega_m=True, omega_lambda=False)
        with pytest.raises(ValueError):
            ct.lookback_time_gyr(1.0, omega_m=False, omega_lambda=True)

    def test_dunder_all_exports(self) -> None:
        for name in ct.__all__:
            assert hasattr(ct, name)
