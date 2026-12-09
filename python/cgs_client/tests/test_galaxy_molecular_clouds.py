"""Tests for Giant Molecular Cloud (GMC) scaling relations and virial equilibrium."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import galaxy_molecular_clouds as gmc


class TestConstants:
    def test_gravitational_constant_consistency(self) -> None:
        expected = gmc.G_CGS * gmc.MSUN_G / (gmc.PC_CM * gmc.KM_CM * gmc.KM_CM)
        assert gmc.G_PC_KMS2_MSUN == pytest.approx(expected, rel=1e-15)
        assert gmc.G_PC_KMS2_MSUN == pytest.approx(4.30091727e-3, rel=1e-6)

    def test_all_exports_exist(self) -> None:
        for name in gmc.__all__:
            assert hasattr(gmc, name)


class TestSolomon87LarsonLinewidth:
    def test_exact_normalization_at_1pc(self) -> None:
        assert gmc.solomon87_larson_linewidth_kms(1.0) == 0.72
        assert gmc.solomon87_larson_linewidth_kms(1.0, sigma0_1pc_kms=1.1, slope=0.38) == 1.1

    def test_sqrt_scaling_default(self) -> None:
        v1 = gmc.solomon87_larson_linewidth_kms(4.0)
        v2 = gmc.solomon87_larson_linewidth_kms(16.0)
        assert v1 == pytest.approx(0.72 * 2.0, rel=1e-15)
        assert v2 == pytest.approx(2.0 * v1, rel=1e-15)

    def test_larson81_custom_slope(self) -> None:
        val = gmc.solomon87_larson_linewidth_kms(10.0, sigma0_1pc_kms=1.1, slope=0.38)
        assert val == pytest.approx(1.1 * (10.0**0.38), rel=1e-15)

    def test_monotonic_with_radius(self) -> None:
        radii = [0.5, 1.0, 5.0, 20.0, 100.0]
        vals = [gmc.solomon87_larson_linewidth_kms(r) for r in radii]
        assert vals == sorted(vals)
        assert len(set(vals)) == len(vals)


class TestHeyer09LinewidthSizeCoeff:
    @pytest.mark.parametrize(
        ("radius_pc", "sigma_msun_pc2", "alpha_vir"),
        [
            (1.0, 100.0, 1.0),
            (10.0, 42.0, 1.0),
            (25.0, 200.0, 2.0),
            (50.0, 1500.0, 0.5),
            (0.3, 15.0, 3.5),
        ],
    )
    def test_exact_equivalence_with_virial_parameter(
        self,
        radius_pc: float,
        sigma_msun_pc2: float,
        alpha_vir: float,
    ) -> None:
        v0 = gmc.heyer09_linewidth_size_coeff(sigma_msun_pc2, alpha_vir=alpha_vir)
        sigma_v_kms = v0 * math.sqrt(radius_pc)
        mass_msun = gmc.gmc_mass_msun(radius_pc, sigma_msun_pc2)
        recovered_alpha = gmc.gmc_virial_parameter(radius_pc, sigma_v_kms, mass_msun)
        assert recovered_alpha == pytest.approx(alpha_vir, rel=1e-13, abs=0.0)

    def test_scaling_with_surface_density_and_alpha(self) -> None:
        v_base = gmc.heyer09_linewidth_size_coeff(100.0, alpha_vir=1.0)
        v_4sigma = gmc.heyer09_linewidth_size_coeff(400.0, alpha_vir=1.0)
        v_4alpha = gmc.heyer09_linewidth_size_coeff(100.0, alpha_vir=4.0)
        assert v_4sigma == pytest.approx(2.0 * v_base, rel=1e-15)
        assert v_4alpha == pytest.approx(2.0 * v_base, rel=1e-15)

    def test_galactic_gmc_benchmark(self) -> None:
        # At Sigma = 100 Msun/pc^2, alpha_vir = 1 -> v0 ~ 0.520 km/s/pc^0.5
        v0_eq = gmc.heyer09_linewidth_size_coeff(100.0, alpha_vir=1.0)
        assert v0_eq == pytest.approx(0.51984, rel=1e-4)
        # Marginally bound (alpha_vir = 2) -> v0 ~ 0.735 km/s/pc^0.5 (close to Solomon+87 0.72)
        v0_bound = gmc.heyer09_linewidth_size_coeff(100.0, alpha_vir=2.0)
        assert v0_bound == pytest.approx(0.73517, rel=1e-4)


class TestTimescales:
    def test_crossing_time_benchmark(self) -> None:
        t_cross = gmc.gmc_crossing_time_myr(10.0, 9.78)
        assert t_cross == pytest.approx(2.0, rel=1e-3)

    def test_crossing_time_scaling(self) -> None:
        t1 = gmc.gmc_crossing_time_myr(5.0, 2.0)
        t2 = gmc.gmc_crossing_time_myr(15.0, 2.0)
        t3 = gmc.gmc_crossing_time_myr(5.0, 6.0)
        assert t2 == pytest.approx(3.0 * t1, rel=1e-15)
        assert t3 == pytest.approx(t1 / 3.0, rel=1e-15)

    def test_free_fall_time_and_virial_ratio(self) -> None:
        radius_pc = 15.0
        sigma_msun_pc2 = 120.0
        rho = gmc.gmc_mean_density_g_cm3(radius_pc, sigma_msun_pc2)
        t_ff = gmc.gmc_free_fall_time_myr(rho)
        # For alpha_vir = 1 uniform sphere, t_cross / t_ff = 4 * sqrt(10) / pi
        v0 = gmc.heyer09_linewidth_size_coeff(sigma_msun_pc2, alpha_vir=1.0)
        t_cross = gmc.gmc_crossing_time_myr(radius_pc, v0 * math.sqrt(radius_pc))
        expected_ratio = 4.0 * math.sqrt(10.0) / math.pi
        assert (t_cross / t_ff) == pytest.approx(expected_ratio, rel=1e-13)


class TestPressures:
    def test_internal_turbulent_pressure_cgs_identity(self) -> None:
        rho = 5.0e-22
        sigma_v = 4.0
        p_turb = gmc.gmc_internal_turbulent_pressure_k_cm3(rho, sigma_v)
        expected = rho * (sigma_v * 1.0e5) ** 2 / gmc.KB_CGS
        assert p_turb == pytest.approx(expected, rel=1e-15)
        # Quadratic in sigma_v, linear in rho
        assert gmc.gmc_internal_turbulent_pressure_k_cm3(2.0 * rho, sigma_v) == pytest.approx(
            2.0 * p_turb,
            rel=1e-15,
        )
        assert gmc.gmc_internal_turbulent_pressure_k_cm3(rho, 3.0 * sigma_v) == pytest.approx(
            9.0 * p_turb,
            rel=1e-15,
        )

    def test_self_gravity_pressure_uniform_sphere_exact(self) -> None:
        sigma = 100.0
        p_grav = gmc.gmc_self_gravity_pressure_k_cm3(sigma)
        sigma_cgs = sigma * gmc.MSUN_PC2_TO_G_CM2
        expected = (3.0 * math.pi / 20.0) * gmc.G_CGS * sigma_cgs * sigma_cgs / gmc.KB_CGS
        assert p_grav == pytest.approx(expected, rel=1e-15)

        # Verify exact equivalence with |W| / (3 V) for any radius R
        for radius_pc in (1.0, 12.5, 80.0):
            mass_g = gmc.gmc_mass_msun(radius_pc, sigma) * gmc.MSUN_G
            r_cm = radius_pc * gmc.PC_CM
            w_abs = 0.6 * gmc.G_CGS * mass_g * mass_g / r_cm
            vol_cm3 = (4.0 / 3.0) * math.pi * (r_cm**3)
            p_virial_k_cm3 = w_abs / (3.0 * vol_cm3 * gmc.KB_CGS)
            assert p_grav == pytest.approx(p_virial_k_cm3, rel=1e-14)

    def test_self_gravity_pressure_scaling(self) -> None:
        p1 = gmc.gmc_self_gravity_pressure_k_cm3(50.0, geom_factor=0.6)
        p2 = gmc.gmc_self_gravity_pressure_k_cm3(150.0, geom_factor=0.6)
        p3 = gmc.gmc_self_gravity_pressure_k_cm3(50.0, geom_factor=0.73)
        assert p2 == pytest.approx(9.0 * p1, rel=1e-15)
        assert p3 == pytest.approx((0.73 / 0.6) * p1, rel=1e-15)


class TestField11PressureBounded:
    @pytest.mark.parametrize(
        ("radius_pc", "sigma_msun_pc2"),
        [
            (1.0, 50.0),
            (10.0, 100.0),
            (35.0, 400.0),
        ],
    )
    def test_reduces_to_heyer09_at_zero_external_pressure(
        self,
        radius_pc: float,
        sigma_msun_pc2: float,
    ) -> None:
        sigma_v_f11 = gmc.field11_pressure_bounded_sigma_v_kms(radius_pc, sigma_msun_pc2, 0.0)
        sigma_v_h09 = gmc.heyer09_linewidth_size_coeff(sigma_msun_pc2, alpha_vir=1.0) * math.sqrt(radius_pc)
        assert sigma_v_f11 == pytest.approx(sigma_v_h09, rel=1e-14)

    @pytest.mark.parametrize(
        ("radius_pc", "sigma_msun_pc2", "p_ext", "gamma"),
        [
            (10.0, 100.0, 0.0, 0.6),
            (10.0, 100.0, 1.0e5, 0.6),
            (25.0, 40.0, 5.0e5, 0.73),
            (3.0, 500.0, 1.0e7, 0.6),
        ],
    )
    def test_exact_virial_pressure_balance(
        self,
        radius_pc: float,
        sigma_msun_pc2: float,
        p_ext: float,
        gamma: float,
    ) -> None:
        sigma_v = gmc.field11_pressure_bounded_sigma_v_kms(
            radius_pc,
            sigma_msun_pc2,
            p_ext,
            geom_gamma=gamma,
        )
        rho = gmc.gmc_mean_density_g_cm3(radius_pc, sigma_msun_pc2)
        p_turb = gmc.gmc_internal_turbulent_pressure_k_cm3(rho, sigma_v)
        p_grav = gmc.gmc_self_gravity_pressure_k_cm3(sigma_msun_pc2, geom_factor=gamma)
        assert p_turb == pytest.approx(p_grav + p_ext, rel=1e-13)

    def test_pressure_bounded_v_curve_minimum(self) -> None:
        # At fixed P_ext > 0, v0(Sigma) = sigma_v / sqrt(R) attains its minimum
        # where P_grav(Sigma) == P_ext.
        p_ext = 1.0e6
        sigma_cgs_min = math.sqrt((4.0 * p_ext * gmc.KB_CGS) / (0.6 * math.pi * gmc.G_CGS))
        sigma_min = sigma_cgs_min / gmc.MSUN_PC2_TO_G_CM2

        v_at_min = gmc.field11_pressure_bounded_sigma_v_kms(10.0, sigma_min, p_ext)
        v_low = gmc.field11_pressure_bounded_sigma_v_kms(10.0, 0.5 * sigma_min, p_ext)
        v_high = gmc.field11_pressure_bounded_sigma_v_kms(10.0, 2.0 * sigma_min, p_ext)
        assert v_at_min < v_low
        assert v_at_min < v_high
        # At the minimum, P_grav == P_ext so sigma_v = sqrt(2) * sigma_v(P_ext=0)
        v_zero = gmc.field11_pressure_bounded_sigma_v_kms(10.0, sigma_min, 0.0)
        assert v_at_min == pytest.approx(math.sqrt(2.0) * v_zero, rel=1e-13)

    def test_monotonic_with_external_pressure(self) -> None:
        pressures = [0.0, 1.0e4, 1.0e5, 1.0e6, 1.0e7]
        vals = [gmc.field11_pressure_bounded_sigma_v_kms(10.0, 100.0, p) for p in pressures]
        assert vals == sorted(vals)
        assert len(set(vals)) == len(vals)


class TestEvaluateMolecularCloud:
    def test_virialized_cloud_summary(self) -> None:
        radius_pc = 15.0
        sigma = 100.0
        sigma_v = gmc.heyer09_linewidth_size_coeff(sigma, alpha_vir=1.0) * math.sqrt(radius_pc)
        summary = gmc.evaluate_molecular_cloud(radius_pc, sigma, sigma_v, p_ext_k_cm3=0.0)

        assert isinstance(summary, gmc.MolecularCloudSummary)
        assert summary.alpha_vir == pytest.approx(1.0, rel=1e-13)
        assert summary.pressure_ratio_turb_to_grav == pytest.approx(1.0, rel=1e-13)
        assert summary.field11_eq_sigma_v_kms == pytest.approx(sigma_v, rel=1e-13)
        assert summary.linewidth_size_coeff == pytest.approx(summary.heyer09_v0_virial, rel=1e-13)
        assert summary.is_gravitationally_bound is True

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.alpha_vir = 2.0  # type: ignore[misc]

    def test_unbound_cloud_flag(self) -> None:
        radius_pc = 10.0
        sigma = 50.0
        sigma_v_unbound = gmc.heyer09_linewidth_size_coeff(sigma, alpha_vir=2.5) * math.sqrt(radius_pc)
        summary = gmc.evaluate_molecular_cloud(radius_pc, sigma, sigma_v_unbound, p_ext_k_cm3=1.0e5)
        assert summary.alpha_vir == pytest.approx(2.5, rel=1e-13)
        assert summary.is_gravitationally_bound is False
        assert summary.p_ext_k_cm3 == 1.0e5


class TestInputValidation:
    @pytest.mark.parametrize(
        "bad",
        [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "10", None],
    )
    def test_positive_validation_rejects_invalid(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            gmc.solomon87_larson_linewidth_kms(bad)
        with pytest.raises(ValueError):
            gmc.solomon87_larson_linewidth_kms(10.0, sigma0_1pc_kms=bad)
        with pytest.raises(ValueError):
            gmc.solomon87_larson_linewidth_kms(10.0, slope=bad)
        with pytest.raises(ValueError):
            gmc.heyer09_linewidth_size_coeff(bad)
        with pytest.raises(ValueError):
            gmc.heyer09_linewidth_size_coeff(100.0, alpha_vir=bad)
        with pytest.raises(ValueError):
            gmc.gmc_mass_msun(bad, 100.0)
        with pytest.raises(ValueError):
            gmc.gmc_mass_msun(10.0, bad)
        with pytest.raises(ValueError):
            gmc.gmc_mean_density_g_cm3(bad, 100.0)
        with pytest.raises(ValueError):
            gmc.gmc_mean_density_g_cm3(10.0, bad)
        with pytest.raises(ValueError):
            gmc.gmc_virial_parameter(bad, 2.0, 1.0e5)
        with pytest.raises(ValueError):
            gmc.gmc_virial_parameter(10.0, bad, 1.0e5)
        with pytest.raises(ValueError):
            gmc.gmc_virial_parameter(10.0, 2.0, bad)
        with pytest.raises(ValueError):
            gmc.gmc_crossing_time_myr(bad, 2.0)
        with pytest.raises(ValueError):
            gmc.gmc_crossing_time_myr(10.0, bad)
        with pytest.raises(ValueError):
            gmc.gmc_free_fall_time_myr(bad)
        with pytest.raises(ValueError):
            gmc.gmc_internal_turbulent_pressure_k_cm3(bad, 2.0)
        with pytest.raises(ValueError):
            gmc.gmc_internal_turbulent_pressure_k_cm3(1.0e-22, bad)
        with pytest.raises(ValueError):
            gmc.gmc_self_gravity_pressure_k_cm3(bad)
        with pytest.raises(ValueError):
            gmc.gmc_self_gravity_pressure_k_cm3(100.0, geom_factor=bad)
        with pytest.raises(ValueError):
            gmc.field11_pressure_bounded_sigma_v_kms(bad, 100.0, 0.0)
        with pytest.raises(ValueError):
            gmc.field11_pressure_bounded_sigma_v_kms(10.0, bad, 0.0)
        with pytest.raises(ValueError):
            gmc.field11_pressure_bounded_sigma_v_kms(10.0, 100.0, 0.0, geom_gamma=bad)
        with pytest.raises(ValueError):
            gmc.evaluate_molecular_cloud(bad, 100.0, 2.0)
        with pytest.raises(ValueError):
            gmc.evaluate_molecular_cloud(10.0, bad, 2.0)
        with pytest.raises(ValueError):
            gmc.evaluate_molecular_cloud(10.0, 100.0, bad)
        with pytest.raises(ValueError):
            gmc.evaluate_molecular_cloud(10.0, 100.0, 2.0, geom_gamma=bad)

    @pytest.mark.parametrize(
        "bad_pext",
        [-1.0, -1.0e-9, float("nan"), float("inf"), float("-inf"), True, False, "0", None],
    )
    def test_non_negative_pressure_validation(self, bad_pext: Any) -> None:
        with pytest.raises(ValueError):
            gmc.field11_pressure_bounded_sigma_v_kms(10.0, 100.0, bad_pext)
        with pytest.raises(ValueError):
            gmc.evaluate_molecular_cloud(10.0, 100.0, 2.0, p_ext_k_cm3=bad_pext)
