"""Unit tests for pure-Python kilonova & r-process radioactive-heating utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import kilonovae, units
from cgs_client.kilonovae import (
    BLUE_KAPPA_MAX_CM2_G,
    C_CM_S,
    DAY_S,
    DEFAULT_ALPHA_RPROCESS,
    DEFAULT_EPS0_1DAY_ERG_G_S,
    DEFAULT_THERMALIZATION_EFF,
    KILONOVA_KAPPA_REF_CM2_G,
    KILONOVA_MEJ_REF_MSUN,
    KILONOVA_TPEAK_REF_DAYS,
    KILONOVA_VEJ_REF_C,
    MSUN_G,
    PURPLE_KAPPA_MAX_CM2_G,
    SIGMA_SB_CGS,
    classify_kilonova_component,
    kilonova_peak_luminosity_erg_s,
    kilonova_peak_temp_k,
    kilonova_peak_time_days,
    r_process_heating_rate_erg_g_s,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & module API consistency
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_constants_match_units_and_codata(self) -> None:
        assert C_CM_S == pytest.approx(units.C_CM_S, rel=1e-15)
        assert MSUN_G == pytest.approx(units.MSUN_G, rel=1e-15)
        assert DAY_S == 86_400.0
        assert SIGMA_SB_CGS == pytest.approx(5.670_374_419e-5, rel=1e-12)
        assert DEFAULT_THERMALIZATION_EFF == 0.5
        assert DEFAULT_EPS0_1DAY_ERG_G_S == 1.0e10
        assert DEFAULT_ALPHA_RPROCESS == 1.3
        assert KILONOVA_TPEAK_REF_DAYS == 1.6
        assert KILONOVA_MEJ_REF_MSUN == 0.01
        assert KILONOVA_VEJ_REF_C == 0.1
        assert KILONOVA_KAPPA_REF_CM2_G == 1.0
        assert BLUE_KAPPA_MAX_CM2_G == 1.5
        assert PURPLE_KAPPA_MAX_CM2_G == 5.0

    def test_all_exports_exist(self) -> None:
        for name in kilonovae.__all__:
            assert hasattr(kilonovae, name)


# ---------------------------------------------------------------------------
# r-process radioactive heating rate (Metzger 2019)
# ---------------------------------------------------------------------------


class TestRProcessHeatingRate:
    def test_exact_value_at_one_day(self) -> None:
        rate_default = r_process_heating_rate_erg_g_s(1.0)
        assert isinstance(rate_default, float)
        assert rate_default == pytest.approx(
            DEFAULT_THERMALIZATION_EFF * DEFAULT_EPS0_1DAY_ERG_G_S,
            rel=1e-15,
        )

        # Exact f_th * eps0 at t = 1 day for custom parameters as well
        for f_th in (0.25, 0.5, 0.75, 1.0):
            for eps0 in (5.0e9, 1.0e10, 2.5e10):
                val = r_process_heating_rate_erg_g_s(
                    1.0,
                    thermalization_eff=f_th,
                    eps0_1day=eps0,
                    alpha=1.4,
                )
                assert val == pytest.approx(f_th * eps0, rel=1e-15)

    def test_power_law_decay_and_monotonicity(self) -> None:
        t1 = 0.5
        t2 = 5.0
        alpha = 1.3
        e1 = r_process_heating_rate_erg_g_s(t1, alpha=alpha)
        e2 = r_process_heating_rate_erg_g_s(t2, alpha=alpha)
        assert e2 / e1 == pytest.approx(math.pow(t2 / t1, -alpha), rel=1e-14)

        times = (0.1, 0.5, 1.0, 2.0, 5.0, 10.0, 30.0)
        rates = [r_process_heating_rate_erg_g_s(t) for t in times]
        assert all(rates[i] > rates[i + 1] for i in range(len(rates) - 1))

        # Integer input returns float
        rate_int = r_process_heating_rate_erg_g_s(2)
        assert isinstance(rate_int, float)
        assert rate_int == pytest.approx(0.5 * 1.0e10 * math.pow(2.0, -1.3), rel=1e-15)

    def test_keyword_only_parameters(self) -> None:
        with pytest.raises(TypeError):
            r_process_heating_rate_erg_g_s(1.0, 0.5)  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Kilonova diffusion peak time (Metzger 2019, Eq. 20)
# ---------------------------------------------------------------------------


class TestKilonovaPeakTime:
    def test_reference_point_and_scaling_laws(self) -> None:
        # Reference point: M = 0.01 Msun, v = 0.1c, kappa = 1 cm^2/g => 1.6 days
        t0 = kilonova_peak_time_days(0.01, 0.1, 1.0)
        assert isinstance(t0, float)
        assert t0 == pytest.approx(1.6, rel=1e-15)

        # Scaling: t_peak proportional to M^(1/2) * kappa^(1/2) * v^(-1/2)
        assert kilonova_peak_time_days(0.04, 0.1, 1.0) == pytest.approx(2.0 * t0, rel=1e-15)
        assert kilonova_peak_time_days(0.01, 0.1, 4.0) == pytest.approx(2.0 * t0, rel=1e-15)
        assert kilonova_peak_time_days(0.01, 0.4, 1.0) == pytest.approx(0.5 * t0, rel=1e-15)

        # Combined scaling: 9x mass, 4x kappa, 4x velocity => sqrt(9 * 4 / 4) = 3x
        assert kilonova_peak_time_days(0.09, 0.4, 4.0) == pytest.approx(3.0 * t0, rel=1e-15)

    def test_blue_vs_red_peak_time_regimes(self) -> None:
        # Blue lanthanide-poor (kappa ~ 0.5-1 cm^2/g): t_peak ~ 1-2 days
        t_blue = kilonova_peak_time_days(0.01, 0.1, 0.5)
        assert 1.0 <= t_blue <= 2.0

        # Red lanthanide-rich (kappa ~ 10 cm^2/g): t_peak ~ 5-7 days
        t_red = kilonova_peak_time_days(0.01, 0.1, 10.0)
        assert 5.0 <= t_red <= 7.0
        assert t_red > t_blue


# ---------------------------------------------------------------------------
# Kilonova peak luminosity & photospheric temperature
# ---------------------------------------------------------------------------


class TestKilonovaPeakLuminosityAndTemp:
    def test_gw170817_order_of_magnitude_luminosity(self) -> None:
        # GW170817 / AT2017gfo blue-like ejecta: M ~ 0.02-0.05 Msun, v ~ 0.25c, kappa ~ 0.5
        l_blue_low = kilonova_peak_luminosity_erg_s(0.02, 0.25, 0.5)
        l_blue_high = kilonova_peak_luminosity_erg_s(0.05, 0.25, 0.5, thermalization_eff=0.8)
        assert isinstance(l_blue_low, float)
        assert 1.0e41 <= l_blue_low <= 1.0e42
        assert 1.0e41 <= l_blue_high <= 1.0e42

        # Exact Arnett-like relation: L_peak == M_ej * eps_dot(t_peak)
        m_ej, v_c, kappa, f_th = 0.03, 0.2, 0.8, 0.6
        t_p = kilonova_peak_time_days(m_ej, v_c, kappa)
        eps_p = r_process_heating_rate_erg_g_s(t_p, thermalization_eff=f_th)
        l_p = kilonova_peak_luminosity_erg_s(m_ej, v_c, kappa, thermalization_eff=f_th)
        assert l_p == pytest.approx((m_ej * MSUN_G) * eps_p, rel=1e-15)

        # Linear in thermalization_eff
        l_half = kilonova_peak_luminosity_erg_s(m_ej, v_c, kappa, thermalization_eff=0.3)
        assert l_p == pytest.approx(2.0 * l_half, rel=1e-15)

    def test_blue_vs_red_temperature_ordering_and_ranges(self) -> None:
        # Blue lanthanide-poor component: T_peak ~ 5000-7000 K
        t_k_blue = kilonova_peak_temp_k(0.01, 0.1, 0.5)
        assert isinstance(t_k_blue, float)
        assert 5_000.0 <= t_k_blue <= 7_000.0

        # Red lanthanide-rich component: T_peak ~ 1700-3000 K (kappa = 5-10 cm^2/g)
        t_k_red_5 = kilonova_peak_temp_k(0.01, 0.1, 5.0)
        t_k_red_10 = kilonova_peak_temp_k(0.01, 0.1, 10.0)
        assert 2_000.0 <= t_k_red_5 <= 3_000.0
        assert 1_500.0 <= t_k_red_10 <= 2_500.0

        # Ordering: blue is hotter and peaks earlier than red
        assert t_k_blue > t_k_red_5 > t_k_red_10
        assert kilonova_peak_time_days(0.01, 0.1, 10.0) > kilonova_peak_time_days(0.01, 0.1, 0.5)

        # T_peak scales as thermalization_eff^(1/4)
        t_k_full = kilonova_peak_temp_k(0.02, 0.2, 1.0, thermalization_eff=1.0)
        t_k_half = kilonova_peak_temp_k(0.02, 0.2, 1.0, thermalization_eff=0.5)
        assert t_k_full / t_k_half == pytest.approx(math.pow(2.0, 0.25), rel=1e-14)

    @pytest.mark.parametrize(
        ("m_ej", "v_c", "kappa", "f_th"),
        [
            (0.01, 0.1, 0.5, 0.5),
            (0.02, 0.25, 0.5, 0.7),
            (0.03, 0.15, 3.0, 0.5),
            (0.05, 0.1, 10.0, 0.4),
            (0.04, 0.3, 15.0, 1.0),
        ],
    )
    def test_exact_stefan_boltzmann_consistency(
        self,
        m_ej: float,
        v_c: float,
        kappa: float,
        f_th: float,
    ) -> None:
        t_p_days = kilonova_peak_time_days(m_ej, v_c, kappa)
        l_p = kilonova_peak_luminosity_erg_s(m_ej, v_c, kappa, thermalization_eff=f_th)
        temp_p = kilonova_peak_temp_k(m_ej, v_c, kappa, thermalization_eff=f_th)

        r_p_cm = (v_c * C_CM_S) * (t_p_days * DAY_S)
        l_sb = 4.0 * math.pi * (r_p_cm * r_p_cm) * SIGMA_SB_CGS * math.pow(temp_p, 4.0)
        assert l_sb == pytest.approx(l_p, rel=1e-13)

    def test_keyword_only_thermalization_eff(self) -> None:
        with pytest.raises(TypeError):
            kilonova_peak_luminosity_erg_s(0.02, 0.2, 0.5, 0.5)  # type: ignore[misc]
        with pytest.raises(TypeError):
            kilonova_peak_temp_k(0.02, 0.2, 0.5, 0.5)  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Opacity-based kilonova component classification (Kasen+ 2017)
# ---------------------------------------------------------------------------


class TestClassifyKilonovaComponent:
    @pytest.mark.parametrize(
        ("kappa", "expected"),
        [
            (0.1, "blue_lanthanide_poor"),
            (0.5, "blue_lanthanide_poor"),
            (1.0, "blue_lanthanide_poor"),
            (1.499999, "blue_lanthanide_poor"),
            (1.5, "purple_intermediate"),
            (3.0, "purple_intermediate"),
            (4.999999, "purple_intermediate"),
            (5.0, "red_lanthanide_rich"),
            (10.0, "red_lanthanide_rich"),
            (30.0, "red_lanthanide_rich"),
        ],
    )
    def test_classification_boundaries(self, kappa: float, expected: str) -> None:
        assert classify_kilonova_component(kappa) == expected


# ---------------------------------------------------------------------------
# Strict boolean / non-finite / sign / domain validation guards
# ---------------------------------------------------------------------------


_BAD_VALUES: tuple[Any, ...] = (
    True,
    False,
    _FakeNumpyBool(1),
    _FakeNumpyBool(0),
    math.nan,
    math.inf,
    -math.inf,
    "0.5",
    None,
    [0.5],
    0.5 + 1.0j,
)


class TestValidationGuards:
    @pytest.mark.parametrize("bad", _BAD_VALUES)
    def test_rejects_bool_nonfinite_and_nonnumeric(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            r_process_heating_rate_erg_g_s(bad)
        with pytest.raises(ValueError):
            r_process_heating_rate_erg_g_s(1.0, thermalization_eff=bad)
        with pytest.raises(ValueError):
            r_process_heating_rate_erg_g_s(1.0, eps0_1day=bad)
        with pytest.raises(ValueError):
            r_process_heating_rate_erg_g_s(1.0, alpha=bad)

        with pytest.raises(ValueError):
            kilonova_peak_time_days(bad, 0.1, 1.0)
        with pytest.raises(ValueError):
            kilonova_peak_time_days(0.01, bad, 1.0)
        with pytest.raises(ValueError):
            kilonova_peak_time_days(0.01, 0.1, bad)

        with pytest.raises(ValueError):
            kilonova_peak_luminosity_erg_s(bad, 0.1, 1.0)
        with pytest.raises(ValueError):
            kilonova_peak_luminosity_erg_s(0.01, bad, 1.0)
        with pytest.raises(ValueError):
            kilonova_peak_luminosity_erg_s(0.01, 0.1, bad)
        with pytest.raises(ValueError):
            kilonova_peak_luminosity_erg_s(0.01, 0.1, 1.0, thermalization_eff=bad)

        with pytest.raises(ValueError):
            kilonova_peak_temp_k(bad, 0.1, 1.0)
        with pytest.raises(ValueError):
            kilonova_peak_temp_k(0.01, bad, 1.0)
        with pytest.raises(ValueError):
            kilonova_peak_temp_k(0.01, 0.1, bad)
        with pytest.raises(ValueError):
            kilonova_peak_temp_k(0.01, 0.1, 1.0, thermalization_eff=bad)

        with pytest.raises(ValueError):
            classify_kilonova_component(bad)

    def test_sign_zero_and_domain_guards(self) -> None:
        for bad_pos in (0.0, -0.5):
            with pytest.raises(ValueError, match="time_days"):
                r_process_heating_rate_erg_g_s(bad_pos)
            with pytest.raises(ValueError, match="eps0_1day"):
                r_process_heating_rate_erg_g_s(1.0, eps0_1day=bad_pos)
            with pytest.raises(ValueError, match="alpha"):
                r_process_heating_rate_erg_g_s(1.0, alpha=bad_pos)

            with pytest.raises(ValueError, match="m_ejecta_msun"):
                kilonova_peak_time_days(bad_pos, 0.1, 1.0)
            with pytest.raises(ValueError, match="kappa_cm2_g"):
                kilonova_peak_time_days(0.01, 0.1, bad_pos)

            with pytest.raises(ValueError, match="m_ejecta_msun"):
                kilonova_peak_luminosity_erg_s(bad_pos, 0.1, 1.0)
            with pytest.raises(ValueError, match="kappa_cm2_g"):
                kilonova_peak_luminosity_erg_s(0.01, 0.1, bad_pos)

            with pytest.raises(ValueError, match="m_ejecta_msun"):
                kilonova_peak_temp_k(bad_pos, 0.1, 1.0)
            with pytest.raises(ValueError, match="kappa_cm2_g"):
                kilonova_peak_temp_k(0.01, 0.1, bad_pos)

            with pytest.raises(ValueError, match="kappa_cm2_g"):
                classify_kilonova_component(bad_pos)

        # v_ejecta_c domain: strictly 0 < v_ejecta_c < 1
        for bad_v in (-0.1, 0.0, 1.0, 1.2):
            with pytest.raises(ValueError, match="v_ejecta_c"):
                kilonova_peak_time_days(0.01, bad_v, 1.0)
            with pytest.raises(ValueError, match="v_ejecta_c"):
                kilonova_peak_luminosity_erg_s(0.01, bad_v, 1.0)
            with pytest.raises(ValueError, match="v_ejecta_c"):
                kilonova_peak_temp_k(0.01, bad_v, 1.0)

        # thermalization_eff domain: 0 < thermalization_eff <= 1
        for bad_f in (-0.2, 0.0, 1.0001, 2.0):
            with pytest.raises(ValueError, match="thermalization_eff"):
                r_process_heating_rate_erg_g_s(1.0, thermalization_eff=bad_f)
            with pytest.raises(ValueError, match="thermalization_eff"):
                kilonova_peak_luminosity_erg_s(0.01, 0.1, 1.0, thermalization_eff=bad_f)
            with pytest.raises(ValueError, match="thermalization_eff"):
                kilonova_peak_temp_k(0.01, 0.1, 1.0, thermalization_eff=bad_f)
