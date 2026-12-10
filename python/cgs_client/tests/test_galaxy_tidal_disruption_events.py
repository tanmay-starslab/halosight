"""Unit tests for cgs_client.galaxy_tidal_disruption_events."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.galaxy_tidal_disruption_events import (
    CANONICAL_FALLBACK_POWER_INDEX,
    DAY_S,
    DAYS_PER_JULIAN_YEAR,
    EXTREMAL_KERR_HORIZON_RG,
    GM_SUN_CGS,
    R_G_SUN_CM,
    R_SUN_CM,
    SCHWARZSCHILD_HORIZON_RG,
    TDEFallbackSample,
    TidalDisruptionParameters,
    hills_mass_limit_msun,
    tde_fallback_rate_at_time_msun_yr,
    tde_fallback_sample,
    tde_fallback_time_days,
    tde_parameters,
    tde_peak_fallback_rate_msun_yr,
    tde_penetration_factor_beta,
    tidal_disruption_radius_cm,
    tidal_radius_in_rg,
)


class TestTidalRadiusAndHillsLimit:
    """Physical benchmarks and exact identities for R_t and M_Hills."""

    def test_canonical_solar_tidal_radius_cm(self) -> None:
        # For M_BH = 1e6 Msun, M_star = 1 Msun: (M_BH / M_star)^(1/3) = 100.
        r_t = tidal_disruption_radius_cm(1.0e6, 1.0, 1.0)
        assert math.isclose(r_t, 100.0 * R_SUN_CM, rel_tol=1e-13)
        assert math.isclose(r_t, 6.957e12, rel_tol=1e-13)

    def test_tidal_radius_scaling_exponents(self) -> None:
        r_base = tidal_disruption_radius_cm(1.0e6, 1.0, 1.0)
        # R_t scales as R_star * M_BH^(1/3) * M_star^(-1/3)
        assert math.isclose(
            tidal_disruption_radius_cm(8.0e6, 1.0, 1.0) / r_base,
            2.0,
            rel_tol=1e-13,
        )
        assert math.isclose(
            tidal_disruption_radius_cm(1.0e6, 8.0, 1.0) / r_base,
            0.5,
            rel_tol=1e-13,
        )
        assert math.isclose(
            tidal_disruption_radius_cm(1.0e6, 1.0, 2.5) / r_base,
            2.5,
            rel_tol=1e-13,
        )

    def test_tidal_radius_in_rg_canonical(self) -> None:
        r_t_rg = tidal_radius_in_rg(1.0e6, 1.0, 1.0)
        expected = (100.0 * R_SUN_CM) / (1.0e6 * R_G_SUN_CM)
        assert math.isclose(r_t_rg, expected, rel_tol=1e-13)
        # Canonical ~47 r_g for a 10^6 Msun SMBH disrupting a solar-type star.
        assert 47.0 < r_t_rg < 47.3

    def test_hills_mass_schwarzschild_solar_benchmark(self) -> None:
        m_hills = hills_mass_limit_msun(1.0, 1.0)
        # Hills (1975) / Gezari (2021): ~1.14-1.15 x 10^8 Msun for a solar-type star.
        assert 1.13e8 < m_hills < 1.16e8
        assert math.isclose(m_hills, 1.1433e8, rel_tol=5e-4)

    def test_hills_mass_kerr_vs_schwarzschild_ratio(self) -> None:
        m_schw = hills_mass_limit_msun(1.0, 1.0, r_horizon_over_rg=SCHWARZSCHILD_HORIZON_RG)
        m_kerr = hills_mass_limit_msun(1.0, 1.0, r_horizon_over_rg=EXTREMAL_KERR_HORIZON_RG)
        assert math.isclose(m_kerr / m_schw, 2.0**1.5, rel_tol=1e-13)

    @pytest.mark.parametrize(
        ("m_star", "r_star", "r_hor"),
        [
            (1.0, 1.0, 2.0),
            (1.0, 1.0, 1.0),
            (1.0, 1.0, 1.5),
            (0.3, 0.35, 2.0),
            (2.5, 1.8, 1.25),
            (10.0, 4.2, 1.85),
            (0.6, 0.012, 2.0),  # White dwarf
            (1.0, 10.0, 2.0),  # Red giant
        ],
    )
    def test_hills_mass_exact_horizon_identity(
        self,
        m_star: float,
        r_star: float,
        r_hor: float,
    ) -> None:
        m_hills = hills_mass_limit_msun(m_star, r_star, r_horizon_over_rg=r_hor)
        r_t_rg = tidal_radius_in_rg(m_hills, m_star, r_star)
        assert math.isclose(r_t_rg, r_hor, rel_tol=1e-12, abs_tol=1e-12)

    def test_penetration_factor_beta(self) -> None:
        r_t = tidal_disruption_radius_cm(1.0e6)
        assert math.isclose(tde_penetration_factor_beta(r_t, r_t), 1.0, rel_tol=1e-15)
        assert math.isclose(tde_penetration_factor_beta(r_t, 0.5 * r_t), 2.0, rel_tol=1e-15)
        assert math.isclose(tde_penetration_factor_beta(r_t, 2.0 * r_t), 0.5, rel_tol=1e-15)


class TestFallbackTimescaleAndDecay:
    """Rees (1988) / Phinney (1989) / Stone et al. (2013) fallback physics."""

    def test_canonical_fallback_time_days(self) -> None:
        t_fb = tde_fallback_time_days(1.0e6, 1.0, 1.0)
        # Classic ~41 days for 10^6 Msun BH disrupting a solar-type star.
        assert 40.5 < t_fb < 41.5
        assert math.isclose(t_fb, 40.954, rel_tol=1e-3)

    @pytest.mark.parametrize(
        ("m_bh", "m_star", "r_star"),
        [
            (1.0e6, 1.0, 1.0),
            (1.0e7, 0.5, 0.6),
            (3.0e5, 2.0, 1.7),
        ],
    )
    def test_fallback_time_matches_direct_tidal_radius_formula(
        self,
        m_bh: float,
        m_star: float,
        r_star: float,
    ) -> None:
        r_t = tidal_disruption_radius_cm(m_bh, m_star, r_star)
        gm_bh = m_bh * GM_SUN_CGS
        direct_days = (
            (math.pi / math.sqrt(2.0))
            * math.sqrt((r_t**3) / gm_bh)
            * math.sqrt(m_bh / m_star)
            / DAY_S
        )
        assert math.isclose(
            tde_fallback_time_days(m_bh, m_star, r_star),
            direct_days,
            rel_tol=1e-12,
        )

    def test_fallback_time_scaling_exponents(self) -> None:
        t_base = tde_fallback_time_days(1.0e6, 1.0, 1.0)
        assert math.isclose(tde_fallback_time_days(4.0e6, 1.0, 1.0) / t_base, 2.0, rel_tol=1e-13)
        assert math.isclose(tde_fallback_time_days(1.0e6, 2.0, 1.0) / t_base, 0.5, rel_tol=1e-13)
        assert math.isclose(tde_fallback_time_days(1.0e6, 1.0, 4.0) / t_base, 8.0, rel_tol=1e-13)

    def test_peak_fallback_rate_canonical(self) -> None:
        mdot_peak = tde_peak_fallback_rate_msun_yr(1.0e6, 1.0, 1.0)
        # ~3 Msun/yr for 10^6 Msun BH disrupting a solar-type star.
        assert 2.9 < mdot_peak < 3.1
        assert math.isclose(mdot_peak, 2.9728, rel_tol=1e-3)

    @pytest.mark.parametrize(
        ("m_bh", "m_star", "r_star"),
        [
            (1.0e6, 1.0, 1.0),
            (5.0e6, 0.4, 0.5),
            (2.0e5, 3.0, 2.1),
        ],
    )
    def test_bound_mass_conservation_analytic_and_numerical(
        self,
        m_bh: float,
        m_star: float,
        r_star: float,
    ) -> None:
        t_fb_days = tde_fallback_time_days(m_bh, m_star, r_star)
        mdot_peak = tde_peak_fallback_rate_msun_yr(m_bh, m_star, r_star)

        # Exact analytic integral: (3/2) * mdot_peak * t_fb = (1/2) * M_star.
        t_fb_yr = t_fb_days / DAYS_PER_JULIAN_YEAR
        analytic_bound_mass = 1.5 * mdot_peak * t_fb_yr
        assert math.isclose(analytic_bound_mass, 0.5 * m_star, rel_tol=1e-13)

        # Numerical trapezoidal integration in u = ln(t / t_fb) from u = 0 to u = 18
        # plus the tiny analytic tail beyond t_max = t_fb * exp(18).
        u_max = 18.0
        n_steps = 4000
        du = u_max / n_steps
        total_msun = 0.0
        for i in range(n_steps):
            u0 = i * du
            u1 = (i + 1) * du
            t0 = t_fb_days * math.exp(u0)
            t1 = t_fb_days * math.exp(u1)
            f0 = tde_fallback_rate_at_time_msun_yr(t0, t_fb_days, mdot_peak) * (
                t0 / DAYS_PER_JULIAN_YEAR
            )
            f1 = tde_fallback_rate_at_time_msun_yr(t1, t_fb_days, mdot_peak) * (
                t1 / DAYS_PER_JULIAN_YEAR
            )
            total_msun += 0.5 * (f0 + f1) * du

        # Analytic tail: int_{t_max}^{inf} mdot_peak (t/t_fb)^(-5/3) dt
        tail_msun = 1.5 * mdot_peak * t_fb_yr * math.exp((-2.0 / 3.0) * u_max)
        assert math.isclose(total_msun + tail_msun, 0.5 * m_star, rel_tol=1e-5)

    def test_fallback_rate_exact_at_t_fb_and_power_law_decay(self) -> None:
        t_fb = tde_fallback_time_days(1.0e6)
        mdot_peak = tde_peak_fallback_rate_msun_yr(1.0e6)

        assert tde_fallback_rate_at_time_msun_yr(t_fb, t_fb, mdot_peak) == mdot_peak

        # At t = 8 * t_fb, (8)^(-5/3) = 2^(-5) = 1/32 exactly.
        mdot_8 = tde_fallback_rate_at_time_msun_yr(8.0 * t_fb, t_fb, mdot_peak)
        assert math.isclose(mdot_8 / mdot_peak, 1.0 / 32.0, rel_tol=1e-13)

        # Monotonic decrease with time.
        mdot_2 = tde_fallback_rate_at_time_msun_yr(2.0 * t_fb, t_fb, mdot_peak)
        mdot_4 = tde_fallback_rate_at_time_msun_yr(4.0 * t_fb, t_fb, mdot_peak)
        assert mdot_peak > mdot_2 > mdot_4 > mdot_8 > 0.0

    def test_fallback_rate_custom_power_index(self) -> None:
        mdot = tde_fallback_rate_at_time_msun_yr(
            100.0,
            50.0,
            4.0,
            power_index=-2.0,
        )
        assert math.isclose(mdot, 1.0, rel_tol=1e-14)

        # Partial TDE steeper slope (-9/4 = -2.25) decays faster than -5/3.
        mdot_full = tde_fallback_rate_at_time_msun_yr(
            100.0,
            50.0,
            4.0,
            power_index=CANONICAL_FALLBACK_POWER_INDEX,
        )
        mdot_partial = tde_fallback_rate_at_time_msun_yr(
            100.0,
            50.0,
            4.0,
            power_index=-9.0 / 4.0,
        )
        assert mdot_partial < mdot_full


class TestDataclassesAndBuilders:
    """Frozen dataclasses, horizon classification, and immutability."""

    def test_tde_parameters_builder_and_immutability(self) -> None:
        params = tde_parameters(1.0e6, 1.0, 1.0)
        assert isinstance(params, TidalDisruptionParameters)
        assert params.is_disrupted_outside_horizon is True
        assert math.isclose(params.r_tidal_cm, tidal_disruption_radius_cm(1.0e6), rel_tol=1e-14)
        assert math.isclose(params.r_tidal_rg, tidal_radius_in_rg(1.0e6), rel_tol=1e-14)
        assert math.isclose(params.hills_mass_msun, hills_mass_limit_msun(), rel_tol=1e-14)
        assert math.isclose(params.t_fb_days, tde_fallback_time_days(1.0e6), rel_tol=1e-14)
        assert math.isclose(
            params.mdot_peak_msun_yr,
            tde_peak_fallback_rate_msun_yr(1.0e6),
            rel_tol=1e-14,
        )

        with pytest.raises(FrozenInstanceError):
            params.m_bh_msun = 2.0e6  # type: ignore[misc]

    def test_horizon_disruption_flag_schwarzschild_vs_kerr(self) -> None:
        # 2 x 10^8 Msun exceeds Schwarzschild Hills limit (~1.14e8 Msun)
        # but lies below extremal Kerr Hills limit (~3.23e8 Msun).
        schw = tde_parameters(2.0e8, 1.0, 1.0, r_horizon_over_rg=2.0)
        kerr = tde_parameters(2.0e8, 1.0, 1.0, r_horizon_over_rg=1.0)
        assert schw.is_disrupted_outside_horizon is False
        assert kerr.is_disrupted_outside_horizon is True

    def test_tde_fallback_sample_builder_and_immutability(self) -> None:
        sample = tde_fallback_sample(80.0, 40.0, 3.0)
        assert isinstance(sample, TDEFallbackSample)
        assert sample.time_days == 80.0
        assert sample.t_fb_days == 40.0
        assert sample.mdot_peak_msun_yr == 3.0
        assert sample.power_index == CANONICAL_FALLBACK_POWER_INDEX
        assert math.isclose(sample.mdot_msun_yr, 3.0 * (2.0 ** (-5.0 / 3.0)), rel_tol=1e-14)

        with pytest.raises(FrozenInstanceError):
            sample.time_days = 100.0  # type: ignore[misc]

    def test_integer_inputs_accepted(self) -> None:
        r_t = tidal_disruption_radius_cm(1_000_000, 1, 1)
        assert isinstance(r_t, float)
        assert math.isclose(r_t, 100.0 * R_SUN_CM, rel_tol=1e-13)


class TestStrictValidation:
    """Input validation across functions and dataclasses."""

    @pytest.mark.parametrize(
        "bad_val",
        [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "1.0", None],
    )
    def test_positive_input_rejection(self, bad_val: object) -> None:
        with pytest.raises(ValueError):
            tidal_disruption_radius_cm(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tidal_disruption_radius_cm(1.0e6, m_star_msun=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tidal_disruption_radius_cm(1.0e6, r_star_rsun=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tidal_radius_in_rg(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hills_mass_limit_msun(m_star_msun=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hills_mass_limit_msun(r_star_rsun=bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tde_penetration_factor_beta(bad_val, 1.0e12)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tde_penetration_factor_beta(1.0e12, bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tde_fallback_time_days(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tde_peak_fallback_rate_msun_yr(bad_val)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tde_fallback_rate_at_time_msun_yr(bad_val, 40.0, 3.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tde_fallback_rate_at_time_msun_yr(50.0, bad_val, 3.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tde_fallback_rate_at_time_msun_yr(50.0, 40.0, bad_val)  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "bad_horizon",
        [0.999999, 2.000001, 0.0, -2.0, float("nan"), float("inf"), True, False],
    )
    def test_horizon_range_rejection(self, bad_horizon: object) -> None:
        with pytest.raises(ValueError):
            hills_mass_limit_msun(r_horizon_over_rg=bad_horizon)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tde_parameters(1.0e6, r_horizon_over_rg=bad_horizon)  # type: ignore[arg-type]

    def test_time_before_fallback_rejected(self) -> None:
        with pytest.raises(ValueError, match="time_days"):
            tde_fallback_rate_at_time_msun_yr(39.9, 40.0, 3.0)
        with pytest.raises(ValueError, match="time_days"):
            tde_fallback_sample(39.9, 40.0, 3.0)

    @pytest.mark.parametrize(
        "bad_index",
        [0.0, 0.5, 5.0 / 3.0, float("nan"), float("inf"), float("-inf"), True, False],
    )
    def test_power_index_rejection(self, bad_index: object) -> None:
        with pytest.raises(ValueError):
            tde_fallback_rate_at_time_msun_yr(
                80.0,
                40.0,
                3.0,
                power_index=bad_index,  # type: ignore[arg-type]
            )

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError):
            hills_mass_limit_msun(1.0, 1.0e250)
        with pytest.raises(ValueError):
            tde_fallback_rate_at_time_msun_yr(1.0e300, 1.0, 1.0, power_index=-10.0)

    def test_dataclass_post_init_validation(self) -> None:
        with pytest.raises(ValueError):
            TidalDisruptionParameters(
                m_bh_msun=1.0e6,
                m_star_msun=1.0,
                r_star_rsun=1.0,
                r_horizon_over_rg=2.0,
                r_tidal_cm=6.957e12,
                r_tidal_rg=47.1,
                hills_mass_msun=1.14e8,
                is_disrupted_outside_horizon=1,  # type: ignore[arg-type]
                t_fb_days=41.0,
                mdot_peak_msun_yr=3.0,
            )
        with pytest.raises(ValueError):
            TDEFallbackSample(
                time_days=10.0,
                t_fb_days=40.0,
                mdot_msun_yr=3.0,
                mdot_peak_msun_yr=3.0,
                power_index=-5.0 / 3.0,
            )
