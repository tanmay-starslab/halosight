"""Unit tests for pure-Python cool-core ICM entropy & Vikhlinin+06 profiles."""

from __future__ import annotations

import math

import pytest

from cgs_client import icm_entropy
from cgs_client.icm_entropy import (
    CAVAGNOLO09_R_REF_KPC,
    DEFAULT_CAVAGNOLO09_ALPHA,
    STRONG_COOL_CORE_K0_MAX_KEV_CM2,
    VOIT05_NORMALIZATION,
    VOIT05_SLOPE,
    WEAK_COOL_CORE_K0_MAX_KEV_CM2,
    cavagnolo09_entropy_kev_cm2,
    classify_cool_core_k0,
    icm_pressure_kev_cm3_from_entropy,
    icm_temp_kev_from_entropy,
    vikhlinin06_temperature_profile_kev,
    voit05_baseline_entropy_kev_cm2,
)


class _FakeNumpyBool:
    """Mimics ``numpy.bool_`` for bool-like guard testing without numpy."""

    pass


_FakeNumpyBool.__name__ = "bool_"


class TestCavagnolo09Entropy:
    """Tests for Cavagnolo et al. (2009, Eq. 5) ACCEPT entropy profile."""

    def test_exact_center_equals_k0(self) -> None:
        assert cavagnolo09_entropy_kev_cm2(0.0, 15.0, 120.0) == 15.0
        assert cavagnolo09_entropy_kev_cm2(0.0, 0.0, 120.0) == 0.0
        assert cavagnolo09_entropy_kev_cm2(0.0, 250.0, 150.0, alpha=1.25) == 250.0

    def test_exact_100_kpc_equals_k0_plus_k100(self) -> None:
        assert cavagnolo09_entropy_kev_cm2(100.0, 15.0, 120.0) == 135.0
        assert cavagnolo09_entropy_kev_cm2(
            CAVAGNOLO09_R_REF_KPC, 22.5, 117.5, alpha=1.35
        ) == 140.0

    def test_radial_power_law_scaling(self) -> None:
        k0 = 10.0
        k100 = 150.0
        alpha = 1.2
        r = 250.0
        expected = k0 + k100 * math.pow(r / 100.0, alpha)
        assert math.isclose(
            cavagnolo09_entropy_kev_cm2(r, k0, k100, alpha=alpha),
            expected,
            rel_tol=1e-14,
        )

    def test_monotonic_increase_with_radius(self) -> None:
        radii = [0.0, 10.0, 50.0, 100.0, 300.0, 1000.0]
        values = [cavagnolo09_entropy_kev_cm2(r, 12.0, 130.0) for r in radii]
        assert all(values[i] < values[i + 1] for i in range(len(values) - 1))

    def test_zero_k100_returns_constant_floor(self) -> None:
        for r in (0.0, 25.0, 100.0, 500.0):
            assert cavagnolo09_entropy_kev_cm2(r, 42.0, 0.0) == 42.0

    def test_integer_inputs_accepted(self) -> None:
        val = cavagnolo09_entropy_kev_cm2(100, 20, 100, alpha=1)
        assert val == 120.0

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"r_kpc": -1.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0},
            {"r_kpc": 10.0, "k0_kev_cm2": -0.1, "k100_kev_cm2": 100.0},
            {"r_kpc": 10.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": -5.0},
            {"r_kpc": 10.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0, "alpha": 0.0},
            {"r_kpc": 10.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0, "alpha": -1.1},
            {"r_kpc": float("nan"), "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0},
            {"r_kpc": float("inf"), "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0},
            {"r_kpc": 10.0, "k0_kev_cm2": float("inf"), "k100_kev_cm2": 100.0},
            {"r_kpc": 10.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": float("nan")},
            {"r_kpc": 10.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0, "alpha": float("inf")},
            {"r_kpc": True, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0},
            {"r_kpc": 10.0, "k0_kev_cm2": False, "k100_kev_cm2": 100.0},
            {"r_kpc": 10.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": True},
            {"r_kpc": 10.0, "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0, "alpha": True},
            {"r_kpc": _FakeNumpyBool(), "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0},
            {"r_kpc": "100", "k0_kev_cm2": 10.0, "k100_kev_cm2": 100.0},
        ],
    )
    def test_invalid_inputs_raise_value_error(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            cavagnolo09_entropy_kev_cm2(**kwargs)  # type: ignore[arg-type]


class TestClassifyCoolCoreK0:
    """Tests for ACCEPT / Hudson+10 K_0 cool-core classification."""

    @pytest.mark.parametrize(
        ("k0", "expected"),
        [
            (0.0, "strong_cool_core"),
            (12.5, "strong_cool_core"),
            (STRONG_COOL_CORE_K0_MAX_KEV_CM2, "strong_cool_core"),
            (30.0001, "weak_cool_core"),
            (65.0, "weak_cool_core"),
            (WEAK_COOL_CORE_K0_MAX_KEV_CM2, "weak_cool_core"),
            (100.0001, "non_cool_core"),
            (350.0, "non_cool_core"),
        ],
    )
    def test_boundaries_and_regimes(self, k0: float, expected: str) -> None:
        assert classify_cool_core_k0(k0) == expected

    @pytest.mark.parametrize(
        "bad_k0",
        [
            -0.01,
            -10.0,
            float("nan"),
            float("inf"),
            float("-inf"),
            True,
            False,
            _FakeNumpyBool(),
            "30",
        ],
    )
    def test_invalid_k0_raises_value_error(self, bad_k0: object) -> None:
        with pytest.raises(ValueError):
            classify_cool_core_k0(bad_k0)  # type: ignore[arg-type]


class TestVoit05BaselineEntropy:
    """Tests for Voit, Kay & Bryan (2005) gravity-only baseline entropy."""

    def test_zero_radius_returns_zero(self) -> None:
        assert voit05_baseline_entropy_kev_cm2(0.0, 1500.0) == 0.0

    def test_r200_normalization(self) -> None:
        k200 = 1200.0
        assert math.isclose(
            voit05_baseline_entropy_kev_cm2(1.0, k200),
            VOIT05_NORMALIZATION * k200,
            rel_tol=1e-14,
        )

    def test_power_law_slope_1_1(self) -> None:
        k200 = 1000.0
        k_lo = voit05_baseline_entropy_kev_cm2(0.25, k200)
        k_hi = voit05_baseline_entropy_kev_cm2(0.5, k200)
        assert math.isclose(k_hi / k_lo, math.pow(2.0, VOIT05_SLOPE), rel_tol=1e-14)

    def test_linear_in_k200(self) -> None:
        k1 = voit05_baseline_entropy_kev_cm2(0.3, 500.0)
        k2 = voit05_baseline_entropy_kev_cm2(0.3, 1500.0)
        assert math.isclose(k2 / k1, 3.0, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("r_over_r200", "k200"),
        [
            (-0.1, 1000.0),
            (0.5, 0.0),
            (0.5, -100.0),
            (float("nan"), 1000.0),
            (float("inf"), 1000.0),
            (0.5, float("nan")),
            (0.5, float("inf")),
            (True, 1000.0),
            (0.5, False),
            (_FakeNumpyBool(), 1000.0),
            ("0.5", 1000.0),
        ],
    )
    def test_invalid_inputs_raise_value_error(
        self, r_over_r200: object, k200: object
    ) -> None:
        with pytest.raises(ValueError):
            voit05_baseline_entropy_kev_cm2(r_over_r200, k200)  # type: ignore[arg-type]


class TestVikhlinin06TemperatureProfile:
    """Tests for Vikhlinin et al. (2006, Eqs. 4-6) 3D temperature profile."""

    def test_exact_central_cool_core_limit_when_a_out_zero(self) -> None:
        t0 = 10.0
        t_min_ratio = 0.45
        assert (
            vikhlinin06_temperature_profile_kev(0.0, t0, t_min_ratio=t_min_ratio)
            == t_min_ratio * t0
        )
        assert (
            vikhlinin06_temperature_profile_kev(0.0, 8.0, t_min_ratio=0.35, a_out=0.0)
            == 0.35 * 8.0
        )

    def test_cool_core_rise_and_outer_decline(self) -> None:
        t0 = 10.0
        t_center = vikhlinin06_temperature_profile_kev(0.0, t0)
        t_peak = vikhlinin06_temperature_profile_kev(300.0, t0)
        t_outer = vikhlinin06_temperature_profile_kev(2500.0, t0)
        assert t_center < t_peak
        assert t_outer < t_peak

    def test_exact_cool_core_midpoint_when_no_outer_break(self) -> None:
        t0 = 8.0
        t_min = 0.4
        val = vikhlinin06_temperature_profile_kev(
            70.0, t0, r_cool_kpc=70.0, t_min_ratio=t_min, a_out=0.0, c_out=0.0
        )
        expected = t0 * (1.0 + t_min) / 2.0
        assert math.isclose(val, expected, rel_tol=1e-14)

    def test_exact_outer_break_radius_with_isothermal_core(self) -> None:
        t0 = 6.0
        b_out = 2.0
        c_out = 0.9
        val = vikhlinin06_temperature_profile_kev(
            1000.0,
            t0,
            t_min_ratio=1.0,
            r_t_kpc=1000.0,
            a_out=0.0,
            b_out=b_out,
            c_out=c_out,
        )
        expected = t0 * math.pow(2.0, -c_out / b_out)
        assert math.isclose(val, expected, rel_tol=1e-14)

    def test_nonzero_a_out_behavior(self) -> None:
        # Negative a_out: (r/r_t)^(-a_out) -> 0 as r -> 0
        assert vikhlinin06_temperature_profile_kev(0.0, 8.0, a_out=-0.1) == 0.0

        # Positive a_out: singular at r = 0
        with pytest.raises(ValueError, match="a_out > 0"):
            vikhlinin06_temperature_profile_kev(0.0, 8.0, a_out=0.1)

        # Positive r with positive a_out matches exact formula
        r = 500.0
        t0 = 9.0
        r_cool = 70.0
        t_min = 0.45
        a_cool = 1.9
        r_t = 1000.0
        a_out = 0.15
        b_out = 2.0
        c_out = 0.9
        x_c = math.pow(r / r_cool, a_cool)
        expected = (
            t0
            * ((x_c + t_min) / (x_c + 1.0))
            * math.pow(r / r_t, -a_out)
            / math.pow(1.0 + math.pow(r / r_t, b_out), c_out / b_out)
        )
        assert math.isclose(
            vikhlinin06_temperature_profile_kev(
                r,
                t0,
                r_cool_kpc=r_cool,
                t_min_ratio=t_min,
                a_cool=a_cool,
                r_t_kpc=r_t,
                a_out=a_out,
                b_out=b_out,
                c_out=c_out,
            ),
            expected,
            rel_tol=1e-14,
        )

    @pytest.mark.parametrize(
        "kwargs",
        [
            {"r_kpc": -1.0, "t0_kev": 8.0},
            {"r_kpc": 100.0, "t0_kev": 0.0},
            {"r_kpc": 100.0, "t0_kev": -5.0},
            {"r_kpc": 100.0, "t0_kev": 8.0, "r_cool_kpc": 0.0},
            {"r_kpc": 100.0, "t0_kev": 8.0, "t_min_ratio": 0.0},
            {"r_kpc": 100.0, "t0_kev": 8.0, "t_min_ratio": -0.2},
            {"r_kpc": 100.0, "t0_kev": 8.0, "a_cool": 0.0},
            {"r_kpc": 100.0, "t0_kev": 8.0, "r_t_kpc": -100.0},
            {"r_kpc": 100.0, "t0_kev": 8.0, "a_out": float("nan")},
            {"r_kpc": 100.0, "t0_kev": 8.0, "b_out": 0.0},
            {"r_kpc": 100.0, "t0_kev": 8.0, "c_out": -0.1},
            {"r_kpc": float("nan"), "t0_kev": 8.0},
            {"r_kpc": float("inf"), "t0_kev": 8.0},
            {"r_kpc": True, "t0_kev": 8.0},
            {"r_kpc": 100.0, "t0_kev": False},
            {"r_kpc": 100.0, "t0_kev": 8.0, "a_out": True},
            {"r_kpc": 100.0, "t0_kev": 8.0, "c_out": _FakeNumpyBool()},
        ],
    )
    def test_invalid_inputs_raise_value_error(self, kwargs: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            vikhlinin06_temperature_profile_kev(**kwargs)  # type: ignore[arg-type]


class TestICMThermodynamicIdentities:
    """Tests for exact P_e = K n_e^(5/3) and k_B T = K n_e^(2/3) identities."""

    @pytest.mark.parametrize(
        ("k_kev_cm2", "n_e_cm3"),
        [
            (15.0, 5.0e-2),
            (150.0, 1.0e-2),
            (400.0, 1.0e-3),
            (1200.0, 1.0e-4),
        ],
    )
    def test_exact_pressure_temperature_entropy_identity(
        self, k_kev_cm2: float, n_e_cm3: float
    ) -> None:
        temp = icm_temp_kev_from_entropy(k_kev_cm2, n_e_cm3)
        pressure = icm_pressure_kev_cm3_from_entropy(k_kev_cm2, n_e_cm3)

        # Exact P_e = n_e * k_B T = K * n_e^(5/3)
        assert math.isclose(pressure, n_e_cm3 * temp, rel_tol=1e-14)
        assert math.isclose(pressure, k_kev_cm2 * math.pow(n_e_cm3, 5.0 / 3.0), rel_tol=1e-14)

        # Roundtrip K = (k_B T) * n_e^(-2/3)
        k_recovered = temp * math.pow(n_e_cm3, -2.0 / 3.0)
        assert math.isclose(k_recovered, k_kev_cm2, rel_tol=1e-14)

    def test_zero_inputs_return_zero(self) -> None:
        assert icm_pressure_kev_cm3_from_entropy(0.0, 1e-2) == 0.0
        assert icm_pressure_kev_cm3_from_entropy(100.0, 0.0) == 0.0
        assert icm_temp_kev_from_entropy(0.0, 1e-2) == 0.0
        assert icm_temp_kev_from_entropy(100.0, 0.0) == 0.0

    def test_scaling_with_density(self) -> None:
        k_val = 200.0
        n1 = 1e-3
        n2 = 8e-3  # factor of 8 = 2^3 -> n^(2/3) scales by 4, n^(5/3) scales by 32
        assert math.isclose(
            icm_temp_kev_from_entropy(k_val, n2) / icm_temp_kev_from_entropy(k_val, n1),
            4.0,
            rel_tol=1e-14,
        )
        assert math.isclose(
            icm_pressure_kev_cm3_from_entropy(k_val, n2)
            / icm_pressure_kev_cm3_from_entropy(k_val, n1),
            32.0,
            rel_tol=1e-14,
        )

    @pytest.mark.parametrize(
        ("k_val", "n_e"),
        [
            (-1.0, 1e-2),
            (100.0, -1e-3),
            (float("nan"), 1e-2),
            (100.0, float("inf")),
            (True, 1e-2),
            (100.0, False),
            (_FakeNumpyBool(), 1e-2),
            ("100", 1e-2),
        ],
    )
    def test_invalid_inputs_raise_value_error(
        self, k_val: object, n_e: object
    ) -> None:
        with pytest.raises(ValueError):
            icm_pressure_kev_cm3_from_entropy(k_val, n_e)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            icm_temp_kev_from_entropy(k_val, n_e)  # type: ignore[arg-type]


def test_module_exports() -> None:
    assert DEFAULT_CAVAGNOLO09_ALPHA == 1.1
    for name in icm_entropy.__all__:
        assert hasattr(icm_entropy, name)
