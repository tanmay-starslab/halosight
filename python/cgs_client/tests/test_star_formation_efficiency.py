"""Tests for cgs_client.star_formation_efficiency."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.star_formation_efficiency import (
    G_PC_KMS2_MSUN,
    MAX_MFF_EXPONENT,
    StarFormationEfficiencySummary,
    TurbulentCloudState,
    analyze_turbulent_cloud,
    cloud_freefall_time_myr,
    evaluate_cloud_sfe,
    isothermal_sound_speed_kms,
    krumholz_mckee05_eps_ff,
    lognormal_dense_gas_mass_fraction,
    multifreefall_eps_ff,
    sfr_from_eps_ff_msun_yr,
    turbulent_log_density_variance,
    virial_parameter,
)


class TestVirialParameter:
    def test_exact_virial_equilibrium(self) -> None:
        radius_pc = 10.0
        mass_msun = 1.0e5
        sigma_eq = math.sqrt(G_PC_KMS2_MSUN * mass_msun / (5.0 * radius_pc))
        assert virial_parameter(sigma_eq, radius_pc, mass_msun) == pytest.approx(1.0, rel=1e-12)

    def test_gravitationally_bound_gmc(self) -> None:
        # Typical Milky Way GMC: sigma_1D = 3 km/s, R = 10 pc, M = 1e5 Msun
        alpha = virial_parameter(3.0, 10.0, 1.0e5)
        assert alpha == pytest.approx((5.0 * 9.0 * 10.0) / (G_PC_KMS2_MSUN * 1.0e5), rel=1e-12)
        assert alpha < 2.0

    def test_scaling_relations(self) -> None:
        base = virial_parameter(2.0, 5.0, 1.0e4)
        assert virial_parameter(4.0, 5.0, 1.0e4) == pytest.approx(4.0 * base, rel=1e-12)
        assert virial_parameter(2.0, 10.0, 1.0e4) == pytest.approx(2.0 * base, rel=1e-12)
        assert virial_parameter(2.0, 5.0, 2.0e4) == pytest.approx(0.5 * base, rel=1e-12)

    @pytest.mark.parametrize(
        ("sigma", "radius", "mass"),
        [
            (0.0, 10.0, 1e5),
            (-1.0, 10.0, 1e5),
            (1.0, 0.0, 1e5),
            (1.0, -5.0, 1e5),
            (1.0, 10.0, 0.0),
            (1.0, 10.0, -1e5),
            (True, 10.0, 1e5),
            (1.0, False, 1e5),
            (1.0, 10.0, True),
            (math.nan, 10.0, 1e5),
            (math.inf, 10.0, 1e5),
            ("2.0", 10.0, 1e5),  # type: ignore[arg-type]
        ],
    )
    def test_invalid_inputs(self, sigma: float, radius: float, mass: float) -> None:
        with pytest.raises(ValueError):
            virial_parameter(sigma, radius, mass)


class TestIsothermalSoundSpeed:
    def test_cold_molecular_cloud_10k(self) -> None:
        cs = isothermal_sound_speed_kms(10.0, mu=2.33)
        assert cs == pytest.approx(0.18822, rel=1e-3)
        assert 0.18 < cs < 0.20

    def test_temperature_and_mu_scaling(self) -> None:
        cs10 = isothermal_sound_speed_kms(10.0, mu=2.33)
        cs40 = isothermal_sound_speed_kms(40.0, mu=2.33)
        assert cs40 == pytest.approx(2.0 * cs10, rel=1e-12)

        cs_atomic = isothermal_sound_speed_kms(10.0, mu=1.0)
        assert cs_atomic == pytest.approx(cs10 * math.sqrt(2.33), rel=1e-12)

    @pytest.mark.parametrize("bad", [0.0, -10.0, math.nan, math.inf, True, False, "10"])
    def test_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            isothermal_sound_speed_kms(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            isothermal_sound_speed_kms(10.0, mu=bad)  # type: ignore[arg-type]


class TestTurbulentLogDensityVariance:
    def test_zero_mach_gives_zero_variance(self) -> None:
        assert turbulent_log_density_variance(0.0) == 0.0
        assert turbulent_log_density_variance(0.0, plasma_beta=1.0) == 0.0

    def test_hydrodynamic_limit(self) -> None:
        var = turbulent_log_density_variance(10.0, forcing_b=0.4)
        expected = math.log1p((0.4 * 10.0) ** 2)
        assert var == pytest.approx(expected, rel=1e-12)

    def test_magnetized_suppression_and_high_beta_convergence(self) -> None:
        var_hydro = turbulent_log_density_variance(10.0, forcing_b=0.5, plasma_beta=None)
        var_beta1 = turbulent_log_density_variance(10.0, forcing_b=0.5, plasma_beta=1.0)
        var_beta_low = turbulent_log_density_variance(10.0, forcing_b=0.5, plasma_beta=0.1)
        var_beta_high = turbulent_log_density_variance(10.0, forcing_b=0.5, plasma_beta=1e12)

        assert var_beta_low < var_beta1 < var_hydro
        assert var_beta1 == pytest.approx(math.log1p(0.25 * 100.0 * 0.5), rel=1e-12)
        assert var_beta_high == pytest.approx(var_hydro, rel=1e-10)

    def test_compressive_vs_solenoidal_forcing(self) -> None:
        var_sol = turbulent_log_density_variance(10.0, forcing_b=1.0 / 3.0)
        var_mix = turbulent_log_density_variance(10.0, forcing_b=0.4)
        var_comp = turbulent_log_density_variance(10.0, forcing_b=1.0)
        assert var_sol < var_mix < var_comp

    @pytest.mark.parametrize(
        ("mach", "b", "beta"),
        [
            (-0.1, 0.4, None),
            (math.nan, 0.4, None),
            (math.inf, 0.4, None),
            (True, 0.4, None),
            (5.0, 0.0, None),
            (5.0, -0.4, None),
            (5.0, 1.01, None),
            (5.0, True, None),
            (5.0, 0.4, 0.0),
            (5.0, 0.4, -1.0),
            (5.0, 0.4, False),
            (5.0, 0.4, math.inf),
        ],
    )
    def test_invalid_inputs(self, mach: float, b: float, beta: float | None) -> None:
        with pytest.raises(ValueError):
            turbulent_log_density_variance(mach, forcing_b=b, plasma_beta=beta)


class TestLognormalDenseGasMassFraction:
    def test_exact_half_at_mass_weighted_median(self) -> None:
        for sigma_s in (0.2, 1.0, 2.5, 5.0):
            s_median = 0.5 * sigma_s * sigma_s
            assert lognormal_dense_gas_mass_fraction(s_median, sigma_s) == pytest.approx(
                0.5, rel=1e-15
            )

    def test_strictly_decreasing_and_bounded(self) -> None:
        sigma_s = 1.5
        s_grid = [-5.0, -1.0, 0.0, 0.5, 1.125, 2.0, 4.0, 8.0]
        fracs = [lognormal_dense_gas_mass_fraction(s, sigma_s) for s in s_grid]
        for f in fracs:
            assert 0.0 <= f <= 1.0
        for f_lo, f_hi in zip(fracs, fracs[1:]):
            assert f_lo > f_hi

    def test_asymptotic_limits(self) -> None:
        assert lognormal_dense_gas_mass_fraction(-100.0, 1.0) == pytest.approx(1.0, abs=1e-15)
        assert lognormal_dense_gas_mass_fraction(100.0, 1.0) == 0.0

    @pytest.mark.parametrize(
        ("s_crit", "sigma_s"),
        [
            (math.nan, 1.0),
            (math.inf, 1.0),
            (True, 1.0),
            (0.0, 0.0),
            (0.0, -1.0),
            (0.0, math.nan),
            (0.0, False),
        ],
    )
    def test_invalid_inputs(self, s_crit: float, sigma_s: float) -> None:
        with pytest.raises(ValueError):
            lognormal_dense_gas_mass_fraction(s_crit, sigma_s)


class TestKrumholzMcKee05EpsFF:
    def test_exact_fiducial_normalization(self) -> None:
        assert krumholz_mckee05_eps_ff(1.3, 100.0) == pytest.approx(0.014, rel=1e-15)

    def test_power_law_and_phi_t_scalings(self) -> None:
        base = krumholz_mckee05_eps_ff(1.3, 100.0)
        assert krumholz_mckee05_eps_ff(2.6, 100.0) == pytest.approx(
            base * (2.0 ** -0.68), rel=1e-12
        )
        assert krumholz_mckee05_eps_ff(1.3, 200.0) == pytest.approx(
            base * (2.0 ** -0.32), rel=1e-12
        )
        assert krumholz_mckee05_eps_ff(1.3, 100.0, phi_t=3.82) == pytest.approx(
            0.5 * base, rel=1e-12
        )

    @pytest.mark.parametrize(
        ("alpha", "mach", "phi_t"),
        [
            (0.0, 10.0, 1.91),
            (-1.0, 10.0, 1.91),
            (1.3, 0.0, 1.91),
            (1.3, -10.0, 1.91),
            (1.3, 10.0, 0.0),
            (1.3, 10.0, -1.0),
            (True, 10.0, 1.91),
            (1.3, False, 1.91),
            (1.3, 10.0, True),
            (math.nan, 10.0, 1.91),
        ],
    )
    def test_invalid_inputs(self, alpha: float, mach: float, phi_t: float) -> None:
        with pytest.raises(ValueError):
            krumholz_mckee05_eps_ff(alpha, mach, phi_t=phi_t)


class TestMultifreefallEpsFF:
    def test_exact_value_at_s_crit_equals_sigma_s_squared(self) -> None:
        sigma_s = 1.6
        # At s_crit = sigma_s^2, erfc(0) == 1.0
        eps = multifreefall_eps_ff(sigma_s * sigma_s, sigma_s, eps_core=0.5, phi_t=0.5)
        expected = (0.5 / (2.0 * 0.5)) * math.exp(0.375 * sigma_s * sigma_s)
        assert eps == pytest.approx(expected, rel=1e-14)

    def test_monotonic_in_s_crit_and_parameter_scalings(self) -> None:
        sigma_s = 1.5
        e_low = multifreefall_eps_ff(1.0, sigma_s)
        e_mid = multifreefall_eps_ff(3.0, sigma_s)
        e_high = multifreefall_eps_ff(6.0, sigma_s)
        assert e_low > e_mid > e_high > 0.0

        assert multifreefall_eps_ff(3.0, sigma_s, eps_core=1.0) == pytest.approx(
            2.0 * e_mid, rel=1e-12
        )
        assert multifreefall_eps_ff(3.0, sigma_s, phi_t=1.0) == pytest.approx(
            0.5 * e_mid, rel=1e-12
        )

    def test_overflow_guard(self) -> None:
        sigma_overflow = math.sqrt((MAX_MFF_EXPONENT + 10.0) / 0.375)
        with pytest.raises(ValueError, match="exceeds safe float64 limit"):
            multifreefall_eps_ff(2.0, sigma_overflow)

    @pytest.mark.parametrize(
        ("s_crit", "sigma_s", "eps_core", "phi_t"),
        [
            (math.nan, 1.0, 0.5, 0.5),
            (True, 1.0, 0.5, 0.5),
            (1.0, 0.0, 0.5, 0.5),
            (1.0, -1.0, 0.5, 0.5),
            (1.0, 1.0, 0.0, 0.5),
            (1.0, 1.0, 1.01, 0.5),
            (1.0, 1.0, True, 0.5),
            (1.0, 1.0, 0.5, 0.0),
            (1.0, 1.0, 0.5, -0.5),
            (1.0, 1.0, 0.5, False),
        ],
    )
    def test_invalid_inputs(
        self, s_crit: float, sigma_s: float, eps_core: float, phi_t: float
    ) -> None:
        with pytest.raises(ValueError):
            multifreefall_eps_ff(s_crit, sigma_s, eps_core=eps_core, phi_t=phi_t)


class TestSFRAndFreefallTime:
    def test_sfr_exact_value(self) -> None:
        # 1e6 Msun, t_ff = 2 Myr, eps_ff = 0.01 -> SFR = 0.01 * 1e6 / 2e6 = 0.005 Msun/yr
        assert sfr_from_eps_ff_msun_yr(1.0e6, 2.0, 0.01) == pytest.approx(0.005, rel=1e-15)
        assert sfr_from_eps_ff_msun_yr(1.0e6, 2.0, 0.0) == 0.0

    @pytest.mark.parametrize(
        ("mass", "t_ff", "eps_ff"),
        [
            (0.0, 2.0, 0.01),
            (-1e5, 2.0, 0.01),
            (1e5, 0.0, 0.01),
            (1e5, -2.0, 0.01),
            (1e5, 2.0, -0.01),
            (True, 2.0, 0.01),
            (1e5, False, 0.01),
            (1e5, 2.0, True),
            (1e5, 2.0, math.nan),
        ],
    )
    def test_sfr_invalid_inputs(self, mass: float, t_ff: float, eps_ff: float) -> None:
        with pytest.raises(ValueError):
            sfr_from_eps_ff_msun_yr(mass, t_ff, eps_ff)

    def test_cloud_freefall_time_typical_gmc(self) -> None:
        # M = 1e5 Msun, R = 10 pc -> t_ff ~ 1.656 Myr
        t_ff = cloud_freefall_time_myr(1.0e5, 10.0)
        assert t_ff == pytest.approx(1.656, rel=1e-2)
        # Scaling: R^1.5 / M^0.5
        assert cloud_freefall_time_myr(4.0e5, 10.0) == pytest.approx(0.5 * t_ff, rel=1e-12)
        assert cloud_freefall_time_myr(1.0e5, 40.0) == pytest.approx(8.0 * t_ff, rel=1e-12)


class TestDataclassesAndWorkflow:
    def test_analyze_turbulent_cloud_and_evaluate_sfe(self) -> None:
        cloud = analyze_turbulent_cloud(
            mass_msun=1.0e5,
            radius_pc=10.0,
            sigma_1d_kms=3.0,
            temp_k=10.0,
            forcing_b=0.4,
            plasma_beta=1.0,
        )
        assert isinstance(cloud, TurbulentCloudState)
        assert cloud.is_bound is True
        assert cloud.sound_speed_kms == pytest.approx(
            isothermal_sound_speed_kms(10.0), rel=1e-12
        )
        assert cloud.mach_sonic == pytest.approx(
            math.sqrt(3.0) * 3.0 / cloud.sound_speed_kms, rel=1e-12
        )
        assert cloud.sigma_s == pytest.approx(math.sqrt(cloud.sigma_s_sq), rel=1e-12)

        summary = evaluate_cloud_sfe(cloud, s_crit=4.0)
        assert isinstance(summary, StarFormationEfficiencySummary)
        assert 0.0 < summary.dense_gas_mass_fraction < 1.0
        assert summary.eps_ff_km05 > 0.0
        assert summary.eps_ff_multifreefall > 0.0
        assert summary.sfr_km05_msun_yr == pytest.approx(
            sfr_from_eps_ff_msun_yr(cloud.mass_msun, cloud.t_ff_myr, summary.eps_ff_km05),
            rel=1e-12,
        )
        assert summary.sfr_multifreefall_msun_yr == pytest.approx(
            sfr_from_eps_ff_msun_yr(
                cloud.mass_msun, cloud.t_ff_myr, summary.eps_ff_multifreefall
            ),
            rel=1e-12,
        )

    def test_dataclasses_are_frozen(self) -> None:
        cloud = analyze_turbulent_cloud(1.0e5, 10.0, 3.0, 10.0)
        summary = evaluate_cloud_sfe(cloud, s_crit=3.5)
        with pytest.raises(FrozenInstanceError):
            cloud.alpha_vir = 99.0  # type: ignore[misc]
        with pytest.raises(FrozenInstanceError):
            summary.s_crit = 0.0  # type: ignore[misc]

    def test_evaluate_cloud_sfe_rejects_non_cloud(self) -> None:
        with pytest.raises(ValueError, match="TurbulentCloudState"):
            evaluate_cloud_sfe("not_a_cloud", 3.0)  # type: ignore[arg-type]
