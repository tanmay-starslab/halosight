"""Tests for pure-Python weak-lensing cosmic shear utilities."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client.galaxy_cosmic_shear import (
    BRIDLE_KING07_C1_RHO_CRIT,
    PLANCK18_H0_KMS_MPC,
    PLANCK18_OMEGA_M,
    PLANCK18_SIGMA8,
    SPEED_OF_LIGHT_KMS,
    CosmicShearSummary,
    ShearComponents,
    decompose_shear,
    distortion_from_axis_ratio,
    ellipticity_from_axis_ratio_third_flattening,
    lensing_efficiency_kernel_mpc_inv,
    nla_intrinsic_alignment_coupling,
    s8_clustering_amplitude,
    shear_response_from_distortion,
    summarize_cosmic_shear,
    tangential_cross_shear,
)


class TestS8ClusteringAmplitude:
    """Tests for S_8 = sigma_8 * (Omega_m / 0.3)^0.5."""

    def test_exact_sigma8_at_default_pivot(self) -> None:
        assert s8_clustering_amplitude(0.81, 0.30) == 0.81

    def test_exact_sigma8_at_custom_pivot(self) -> None:
        assert s8_clustering_amplitude(0.785, 0.27, pivot_omega_m=0.27) == 0.785

    def test_planck_2018_reference_value(self) -> None:
        s8 = s8_clustering_amplitude(PLANCK18_SIGMA8, PLANCK18_OMEGA_M)
        expected = 0.8102 * math.sqrt(0.3111 / 0.30)
        assert math.isclose(s8, expected, rel_tol=1e-14, abs_tol=1e-15)
        assert math.isclose(s8, 0.825055, rel_tol=1e-4)

    def test_custom_exponent_and_scaling(self) -> None:
        assert math.isclose(s8_clustering_amplitude(0.80, 0.40, exponent=0.0), 0.80, rel_tol=1e-14)
        s8_low = s8_clustering_amplitude(0.80, 0.25)
        s8_high = s8_clustering_amplitude(0.80, 0.35)
        assert s8_low < 0.80 < s8_high

    @pytest.mark.parametrize(
        ("sigma8", "omega_m", "pivot", "exp"),
        [
            (0.0, 0.30, 0.30, 0.5),
            (-0.8, 0.30, 0.30, 0.5),
            (0.8, 0.0, 0.30, 0.5),
            (0.8, -0.3, 0.30, 0.5),
            (0.8, 0.3, 0.0, 0.5),
            (0.8, 0.3, -0.3, 0.5),
            (math.nan, 0.30, 0.30, 0.5),
            (0.8, math.inf, 0.30, 0.5),
            (0.8, 0.30, 0.30, math.nan),
            (True, 0.30, 0.30, 0.5),
            (0.8, True, 0.30, 0.5),
            (0.8, 0.30, True, 0.5),
            (0.8, 0.30, 0.30, False),
            (0.8, 1e10, 0.30, 1e4),
        ],
    )
    def test_invalid_inputs_raise(self, sigma8: Any, omega_m: Any, pivot: Any, exp: Any) -> None:
        with pytest.raises(ValueError):
            s8_clustering_amplitude(sigma8, omega_m, pivot_omega_m=pivot, exponent=exp)


class TestTangentialCrossShear:
    """Tests for spin-2 tangential/cross shear rotation."""

    @pytest.mark.parametrize("phi_deg", [0.0, 15.0, 30.0, 45.0, 73.2, 90.0, 135.0, 179.9, -42.5])
    @pytest.mark.parametrize(("g1", "g2"), [(0.03, -0.02), (-0.05, 0.04), (0.0, 0.0), (0.1, 0.0)])
    def test_exact_norm_preservation(self, g1: float, g2: float, phi_deg: float) -> None:
        gt, gx = tangential_cross_shear(g1, g2, phi_deg)
        lhs = gt * gt + gx * gx
        rhs = g1 * g1 + g2 * g2
        assert abs(lhs - rhs) < 1e-13

    @pytest.mark.parametrize("phi_deg", [0.0, 17.5, 45.0, 112.3, -63.4])
    def test_exact_180_degree_periodicity(self, phi_deg: float) -> None:
        g1, g2 = 0.042, -0.019
        gt0, gx0 = tangential_cross_shear(g1, g2, phi_deg)
        for shift in (-360.0, -180.0, 180.0, 360.0, 1800.0):
            gt1, gx1 = tangential_cross_shear(g1, g2, phi_deg + shift)
            assert abs(gt1 - gt0) < 1e-13
            assert abs(gx1 - gx0) < 1e-13

    def test_cardinal_position_angles(self) -> None:
        g1, g2 = 0.03, 0.04
        gt0, gx0 = tangential_cross_shear(g1, g2, 0.0)
        assert math.isclose(gt0, -g1, abs_tol=1e-15)
        assert math.isclose(gx0, -g2, abs_tol=1e-15)

        gt90, gx90 = tangential_cross_shear(g1, g2, 90.0)
        assert math.isclose(gt90, g1, abs_tol=1e-15)
        assert math.isclose(gx90, g2, abs_tol=1e-15)

        gt45, gx45 = tangential_cross_shear(g1, g2, 45.0)
        assert math.isclose(gt45, -g2, abs_tol=1e-15)
        assert math.isclose(gx45, g1, abs_tol=1e-15)

        gt135, gx135 = tangential_cross_shear(g1, g2, 135.0)
        assert math.isclose(gt135, g2, abs_tol=1e-15)
        assert math.isclose(gx135, -g1, abs_tol=1e-15)

    def test_decompose_shear_dataclass(self) -> None:
        comp = decompose_shear(0.03, 0.04, 30.0)
        assert isinstance(comp, ShearComponents)
        assert math.isclose(comp.magnitude, 0.05, rel_tol=1e-14)
        assert comp.position_angle_deg == 30.0
        with pytest.raises(dataclasses.FrozenInstanceError):
            comp.gamma_t = 0.0  # type: ignore[misc]

    @pytest.mark.parametrize(
        ("g1", "g2", "phi"),
        [
            (math.nan, 0.0, 0.0),
            (0.0, math.inf, 0.0),
            (0.0, 0.0, -math.inf),
            (True, 0.0, 0.0),
            (0.0, False, 0.0),
            (0.0, 0.0, True),
        ],
    )
    def test_invalid_inputs_raise(self, g1: Any, g2: Any, phi: Any) -> None:
        with pytest.raises(ValueError):
            tangential_cross_shear(g1, g2, phi)


class TestEllipticityAndDistortion:
    """Tests for third flattening |e| and distortion |chi|."""

    def test_round_galaxy_is_zero(self) -> None:
        assert ellipticity_from_axis_ratio_third_flattening(1.0) == 0.0
        assert distortion_from_axis_ratio(1.0) == 0.0

    def test_spot_value_q_half(self) -> None:
        assert math.isclose(ellipticity_from_axis_ratio_third_flattening(0.5), 1.0 / 3.0, rel_tol=1e-15)
        assert math.isclose(distortion_from_axis_ratio(0.5), 3.0 / 5.0, rel_tol=1e-15)

    @pytest.mark.parametrize("q", [0.05, 0.1, 0.25, 0.4, 0.5, 0.7, 0.85, 0.99, 1.0])
    def test_exact_distortion_third_flattening_identity(self, q: float) -> None:
        e = ellipticity_from_axis_ratio_third_flattening(q)
        chi = distortion_from_axis_ratio(q)
        assert 0.0 <= e < 1.0
        assert 0.0 <= chi < 1.0
        assert chi >= e
        reconstructed = (2.0 * e) / (1.0 + e * e)
        assert abs(chi - reconstructed) < 1e-13

    @pytest.mark.parametrize("bad_q", [0.0, -0.2, 1.0001, math.nan, math.inf, True, False, "0.5"])
    def test_invalid_axis_ratio_raises(self, bad_q: Any) -> None:
        with pytest.raises(ValueError):
            ellipticity_from_axis_ratio_third_flattening(bad_q)
        with pytest.raises(ValueError):
            distortion_from_axis_ratio(bad_q)


class TestLensingEfficiencyKernel:
    """Tests for flat-universe lensing efficiency kernel W(chi_l, chi_s)."""

    def test_exact_zero_at_boundaries(self) -> None:
        assert lensing_efficiency_kernel_mpc_inv(0.0, 3000.0, 0.0) == 0.0
        assert lensing_efficiency_kernel_mpc_inv(3000.0, 3000.0, 0.9) == 0.0

    def test_peaks_at_midpoint_for_fixed_z(self) -> None:
        chi_s = 4000.0
        z_l = 0.5
        w_mid = lensing_efficiency_kernel_mpc_inv(0.5 * chi_s, chi_s, z_l)
        for frac in (0.1, 0.25, 0.45, 0.55, 0.75, 0.9):
            w_other = lensing_efficiency_kernel_mpc_inv(frac * chi_s, chi_s, z_l)
            assert 0.0 < w_other < w_mid

    def test_analytic_reference_value(self) -> None:
        chi_l = 1500.0
        chi_s = 3000.0
        z_l = 0.4
        w = lensing_efficiency_kernel_mpc_inv(chi_l, chi_s, z_l)
        expected = (
            1.5
            * (PLANCK18_H0_KMS_MPC / SPEED_OF_LIGHT_KMS) ** 2
            * PLANCK18_OMEGA_M
            * (1.0 + z_l)
            * chi_l
            * (1.0 - chi_l / chi_s)
        )
        assert math.isclose(w, expected, rel_tol=1e-14)
        assert w > 0.0

    def test_parameter_scalings(self) -> None:
        w1 = lensing_efficiency_kernel_mpc_inv(1000.0, 3000.0, 0.5, omega_m=0.3, h0_kms_mpc=70.0)
        w2 = lensing_efficiency_kernel_mpc_inv(1000.0, 3000.0, 0.5, omega_m=0.6, h0_kms_mpc=70.0)
        assert math.isclose(w2, 2.0 * w1, rel_tol=1e-14)

        w3 = lensing_efficiency_kernel_mpc_inv(1000.0, 3000.0, 0.5, omega_m=0.3, h0_kms_mpc=140.0)
        assert math.isclose(w3, 4.0 * w1, rel_tol=1e-14)

    @pytest.mark.parametrize(
        ("chi_l", "chi_s", "z_l", "om", "h0"),
        [
            (-10.0, 3000.0, 0.5, 0.3, 70.0),
            (0.0, 0.0, 0.0, 0.3, 70.0),
            (0.0, -100.0, 0.0, 0.3, 70.0),
            (3100.0, 3000.0, 0.5, 0.3, 70.0),
            (1000.0, 3000.0, -0.1, 0.3, 70.0),
            (1000.0, 3000.0, 0.5, 0.0, 70.0),
            (1000.0, 3000.0, 0.5, 0.3, 0.0),
            (True, 3000.0, 0.5, 0.3, 70.0),
            (1000.0, math.inf, 0.5, 0.3, 70.0),
            (1000.0, 3000.0, math.nan, 0.3, 70.0),
        ],
    )
    def test_invalid_inputs_raise(self, chi_l: Any, chi_s: Any, z_l: Any, om: Any, h0: Any) -> None:
        with pytest.raises(ValueError):
            lensing_efficiency_kernel_mpc_inv(chi_l, chi_s, z_l, omega_m=om, h0_kms_mpc=h0)


class TestNLAIntrinsicAlignment:
    """Tests for Bridle & King (2007) NLA intrinsic alignment coupling."""

    def test_radial_alignment_sign_and_value(self) -> None:
        c1_z0 = nla_intrinsic_alignment_coupling(0.0, 1.0)
        expected = -BRIDLE_KING07_C1_RHO_CRIT * PLANCK18_OMEGA_M
        assert c1_z0 < 0.0
        assert math.isclose(c1_z0, expected, rel_tol=1e-14)

    def test_growth_factor_inverse_scaling(self) -> None:
        c1_z0 = nla_intrinsic_alignment_coupling(0.0, 1.0)
        c1_z1 = nla_intrinsic_alignment_coupling(1.0, 0.61)
        assert math.isclose(c1_z1, c1_z0 / 0.61, rel_tol=1e-14)

    def test_zero_amplitude_returns_positive_zero(self) -> None:
        c1 = nla_intrinsic_alignment_coupling(0.5, 0.78, a_ia=0.0)
        assert c1 == 0.0
        assert math.copysign(1.0, c1) == 1.0

    @pytest.mark.parametrize(
        ("z", "d_z", "a_ia", "om", "c1_norm"),
        [
            (-0.1, 1.0, 1.0, 0.3, 0.0134),
            (0.5, 0.0, 1.0, 0.3, 0.0134),
            (0.5, -0.8, 1.0, 0.3, 0.0134),
            (0.5, 0.8, math.nan, 0.3, 0.0134),
            (0.5, 0.8, 1.0, 0.0, 0.0134),
            (0.5, 0.8, 1.0, 0.3, 0.0),
            (False, 0.8, 1.0, 0.3, 0.0134),
            (0.5, True, 1.0, 0.3, 0.0134),
        ],
    )
    def test_invalid_inputs_raise(self, z: Any, d_z: Any, a_ia: Any, om: Any, c1_norm: Any) -> None:
        with pytest.raises(ValueError):
            nla_intrinsic_alignment_coupling(z, d_z, a_ia=a_ia, omega_m=om, c1_rho_crit=c1_norm)


class TestShearResponsivity:
    """Tests for Bernstein & Jarvis (2002) distortion-to-shear responsivity."""

    def test_zero_shape_noise_gives_unity(self) -> None:
        assert shear_response_from_distortion(0.0) == 1.0

    def test_typical_shape_noise(self) -> None:
        r = shear_response_from_distortion(0.25)
        assert math.isclose(r, 0.875, rel_tol=1e-15)
        assert 0.0 < r <= 1.0

    @pytest.mark.parametrize("bad_val", [-0.01, 2.0, 2.5, math.nan, math.inf, True, False])
    def test_invalid_inputs_raise(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            shear_response_from_distortion(bad_val)


class TestSummarizeCosmicShear:
    """Tests for the consolidated CosmicShearSummary helper."""

    def test_summary_matches_individual_functions(self) -> None:
        summary = summarize_cosmic_shear(
            gamma1=0.025,
            gamma2=-0.015,
            position_angle_deg=35.0,
            axis_ratio_q=0.65,
            chi_lens_mpc=1600.0,
            chi_source_mpc=3400.0,
            z_lens=0.45,
            growth_d_z=0.79,
            rms_distortion_sq=0.22,
            a_ia=1.2,
        )
        assert isinstance(summary, CosmicShearSummary)
        assert summary.s8 == s8_clustering_amplitude(PLANCK18_SIGMA8, PLANCK18_OMEGA_M)
        gt, gx = tangential_cross_shear(0.025, -0.015, 35.0)
        assert summary.shear.gamma_t == gt
        assert summary.shear.gamma_x == gx
        assert summary.third_flattening == ellipticity_from_axis_ratio_third_flattening(0.65)
        assert summary.distortion == distortion_from_axis_ratio(0.65)
        assert summary.lensing_kernel_mpc_inv == lensing_efficiency_kernel_mpc_inv(1600.0, 3400.0, 0.45)
        assert summary.nla_c1 == nla_intrinsic_alignment_coupling(0.45, 0.79, a_ia=1.2)
        assert summary.shear_responsivity == shear_response_from_distortion(0.22)

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.s8 = 0.0  # type: ignore[misc]
