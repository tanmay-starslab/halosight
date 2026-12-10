"""Unit tests for cgs_client.survey_volumes."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import cosmology_utils as cu
from cgs_client import survey_volumes as sv


class _FakeNumpyBool:
    """Minimal stand-in with __name__ == 'bool_' to test bool-like rejection."""


_FakeNumpyBool.__name__ = "bool_"


def _simpson_integrate(
    func: Any,
    a: float,
    b: float,
    n_intervals: int = 200,
) -> float:
    """Composite Simpson's rule for numerical integral parity verification."""
    assert n_intervals % 2 == 0 and n_intervals > 0
    h = (b - a) / n_intervals
    total = float(func(a)) + float(func(b))
    for i in range(1, n_intervals):
        weight = 4.0 if (i % 2 == 1) else 2.0
        total += weight * float(func(a + i * h))
    return total * (h / 3.0)


class TestDifferentialComovingVolume:
    """Tests for differential_comoving_volume_mpc3_sr."""

    def test_zero_redshift_is_exact_zero(self) -> None:
        assert sv.differential_comoving_volume_mpc3_sr(0.0) == 0.0

    @pytest.mark.parametrize("z", [0.05, 0.25, 0.7, 1.5, 3.0, 6.0, 12.0])
    def test_einstein_de_sitter_closed_form(self, z: float) -> None:
        h0 = 70.0
        dc_exact = (2.0 * sv.C_KMS / h0) * (1.0 - 1.0 / math.sqrt(1.0 + z))
        ez_exact = math.pow(1.0 + z, 1.5)
        expected = (sv.C_KMS / h0) * (dc_exact * dc_exact) / ez_exact
        got = sv.differential_comoving_volume_mpc3_sr(
            z,
            h0_kms_mpc=h0,
            omega_m=1.0,
            omega_lambda=0.0,
        )
        assert math.isclose(got, expected, rel_tol=1.0e-12)

    @pytest.mark.parametrize("z", [0.1, 0.5, 2.0, 5.0])
    def test_de_sitter_closed_form(self, z: float) -> None:
        h0 = 67.66
        dh = sv.C_KMS / h0
        expected = dh * dh * dh * z * z
        got = sv.differential_comoving_volume_mpc3_sr(
            z,
            h0_kms_mpc=h0,
            omega_m=0.0,
            omega_lambda=1.0,
        )
        assert math.isclose(got, expected, rel_tol=1.0e-14)

    @pytest.mark.parametrize("z", [0.1, 0.5, 1.0, 2.5, 5.0, 10.0])
    def test_parity_with_cosmology_utils(self, z: float) -> None:
        dc = cu.comoving_distance_mpc(z)
        ez = cu.hubble_e(z)
        expected = (sv.C_KMS / sv.DEFAULT_H0_KMS_MPC) * (dc * dc) / ez
        got = sv.differential_comoving_volume_mpc3_sr(z)
        assert math.isclose(got, expected, rel_tol=1.0e-14)

    def test_h0_inverse_cube_scaling(self) -> None:
        v1 = sv.differential_comoving_volume_mpc3_sr(1.2, h0_kms_mpc=67.66)
        v2 = sv.differential_comoving_volume_mpc3_sr(1.2, h0_kms_mpc=73.0)
        expected_ratio = math.pow(73.0 / 67.66, 3.0)
        assert math.isclose(v1 / v2, expected_ratio, rel_tol=1.0e-14)

    def test_turnover_at_intermediate_redshift(self) -> None:
        dv_low = sv.differential_comoving_volume_mpc3_sr(0.5)
        dv_peak = sv.differential_comoving_volume_mpc3_sr(2.4)
        dv_high = sv.differential_comoving_volume_mpc3_sr(8.0)
        assert dv_peak > dv_low
        assert dv_peak > dv_high

    def test_extreme_redshift_stays_finite(self) -> None:
        val = sv.differential_comoving_volume_mpc3_sr(1.0e120)
        assert math.isfinite(val)
        assert val >= 0.0


class TestSurveyComovingVolume:
    """Tests for survey_comoving_volume_mpc3."""

    @pytest.mark.parametrize(
        ("z1", "z2", "z3", "area_deg2"),
        [
            (0.0, 0.5, 1.0, 100.0),
            (0.2, 1.1, 3.4, 15.5),
            (1.0, 2.5, 6.0, 1000.0),
            (0.0, 0.01, 0.02, 41252.96),
        ],
    )
    def test_exact_shell_volume_additivity(
        self,
        z1: float,
        z2: float,
        z3: float,
        area_deg2: float,
    ) -> None:
        v12 = sv.survey_comoving_volume_mpc3(z1, z2, area_deg2)
        v23 = sv.survey_comoving_volume_mpc3(z2, z3, area_deg2)
        v13 = sv.survey_comoving_volume_mpc3(z1, z3, area_deg2)
        assert math.isclose(v12 + v23, v13, rel_tol=1.0e-14)

    @pytest.mark.parametrize(
        ("z_min", "z_max", "area_deg2"),
        [
            (0.0, 0.5, 250.0),
            (0.3, 1.2, 42.0),
            (1.0, 3.0, 10.0),
            (2.0, 6.0, 5000.0),
        ],
    )
    def test_numerical_integral_parity(
        self,
        z_min: float,
        z_max: float,
        area_deg2: float,
    ) -> None:
        omega_sr = area_deg2 * sv.SR_PER_DEG2
        integrated = _simpson_integrate(
            lambda z: omega_sr * sv.differential_comoving_volume_mpc3_sr(z),
            z_min,
            z_max,
            n_intervals=200,
        )
        exact = sv.survey_comoving_volume_mpc3(z_min, z_max, area_deg2)
        assert math.isclose(integrated, exact, rel_tol=1.0e-10)

    @pytest.mark.parametrize("z_max", [0.1, 0.5, 1.0, 3.0, 10.0])
    def test_full_sky_sphere_volume(self, z_max: float) -> None:
        dc = cu.comoving_distance_mpc(z_max)
        expected_sphere = (4.0 * math.pi / 3.0) * (dc * dc * dc)

        v_exact_sky = sv.survey_comoving_volume_mpc3(0.0, z_max, sv.FULL_SKY_DEG2)
        assert math.isclose(v_exact_sky, expected_sphere, rel_tol=1.0e-14)

        v_rounded_sky = sv.survey_comoving_volume_mpc3(0.0, z_max, 41252.96)
        assert math.isclose(v_rounded_sky, expected_sphere, rel_tol=1.0e-6)

    def test_zero_width_and_zero_area(self) -> None:
        assert sv.survey_comoving_volume_mpc3(1.0, 1.0, 100.0) == 0.0
        assert sv.survey_comoving_volume_mpc3(0.0, 0.0, 100.0) == 0.0
        assert sv.survey_comoving_volume_mpc3(0.5, 1.5, 0.0) == 0.0

    def test_area_linearity(self) -> None:
        v1 = sv.survey_comoving_volume_mpc3(0.5, 1.5, 10.0)
        v2 = sv.survey_comoving_volume_mpc3(0.5, 1.5, 370.0)
        assert math.isclose(v2, 37.0 * v1, rel_tol=1.0e-14)

    def test_narrow_shell_matches_differential_element(self) -> None:
        z0 = 1.5
        dz = 1.0e-7
        area = 100.0
        omega_sr = area * sv.SR_PER_DEG2
        v_shell = sv.survey_comoving_volume_mpc3(z0 - 0.5 * dz, z0 + 0.5 * dz, area)
        v_approx = omega_sr * sv.differential_comoving_volume_mpc3_sr(z0) * dz
        assert math.isclose(v_shell, v_approx, rel_tol=1.0e-7)


class TestSchechterFunctions:
    """Tests for schechter_dn_dl, schechter_dn_dmag, and schechter_dn_dlog10m."""

    @pytest.mark.parametrize("alpha", [-1.8, -1.25, -1.0, -0.5, 0.0, 0.7])
    def test_schechter_dn_dl_at_l_star(self, alpha: float) -> None:
        l_star = 2.5e10
        phi_star = 3.2e-3
        expected = (phi_star / l_star) * math.exp(-1.0)
        got = sv.schechter_dn_dl(l_star, l_star, phi_star, alpha)
        assert math.isclose(got, expected, rel_tol=1.0e-15)

    def test_schechter_dn_dl_underflow_guard(self) -> None:
        l_star = 1.0e10
        phi_star = 1.0e-3
        # Just at the threshold x = 700 is finite and strictly positive.
        at_boundary = sv.schechter_dn_dl(700.0 * l_star, l_star, phi_star, -1.2)
        assert at_boundary > 0.0
        assert math.isfinite(at_boundary)
        # Beyond x > 700 underflows cleanly to 0.0 without OverflowError.
        assert sv.schechter_dn_dl(700.01 * l_star, l_star, phi_star, -1.2) == 0.0
        assert sv.schechter_dn_dl(1.0e6 * l_star, l_star, phi_star, 2.5) == 0.0

    @pytest.mark.parametrize("alpha", [-1.6, -1.25, -1.0, -0.4, 0.0, 0.5])
    @pytest.mark.parametrize("mag_offset", [-4.0, -2.0, -0.5, 0.0, 1.0, 3.0, 6.0])
    def test_magnitude_vs_luminosity_exact_jacobian_identity(
        self,
        alpha: float,
        mag_offset: float,
    ) -> None:
        m_star = -20.44
        mag = m_star + mag_offset
        l_star = 1.5e10
        phi_star = 1.49e-2
        lum = l_star * math.pow(10.0, 0.4 * (m_star - mag))

        phi_m = sv.schechter_dn_dmag(mag, m_star, phi_star, alpha)
        phi_l = sv.schechter_dn_dl(lum, l_star, phi_star, alpha)
        expected_from_jacobian = 0.4 * math.log(10.0) * lum * phi_l
        assert math.isclose(phi_m, expected_from_jacobian, rel_tol=1.0e-13)

    def test_schechter_dn_dmag_bright_cutoff_and_faint_extremes(self) -> None:
        # Bright end: M << M_* -> x > 700 -> clean 0.0
        assert sv.schechter_dn_dmag(-30.0, -20.0, 1.0e-2, -1.25) == 0.0
        assert sv.schechter_dn_dmag(-1000.0, -20.0, 1.0e-2, -1.25) == 0.0
        # Extremely faint end (delta < -308)
        assert sv.schechter_dn_dmag(1000.0, -20.0, 1.0e-2, -0.5) == 0.0
        assert math.isclose(
            sv.schechter_dn_dmag(1000.0, -20.0, 1.0e-2, -1.0),
            0.4 * math.log(10.0) * 1.0e-2,
            rel_tol=1.0e-14,
        )

    @pytest.mark.parametrize("alpha", [-0.5, 0.0, 0.5, 1.2])
    def test_schechter_dn_dlog10m_exact_peak_and_cutoff(self, alpha: float) -> None:
        log10_m_star = 10.66
        phi_star = 3.96e-3
        # Peak of x^(alpha+1) exp(-x) occurs at x = alpha + 1.
        log10_m_peak = log10_m_star + math.log10(alpha + 1.0)
        expected_peak = (
            math.log(10.0)
            * phi_star
            * math.pow(alpha + 1.0, alpha + 1.0)
            * math.exp(-(alpha + 1.0))
        )

        val_peak = sv.schechter_dn_dlog10m(log10_m_peak, log10_m_star, phi_star, alpha)
        val_left = sv.schechter_dn_dlog10m(log10_m_peak - 0.01, log10_m_star, phi_star, alpha)
        val_right = sv.schechter_dn_dlog10m(log10_m_peak + 0.01, log10_m_star, phi_star, alpha)

        assert math.isclose(val_peak, expected_peak, rel_tol=1.0e-14)
        assert val_peak > val_left
        assert val_peak > val_right

        # Exponential cutoff at high mass (Delta > log10(700) ~ 2.845).
        assert sv.schechter_dn_dlog10m(log10_m_star + 3.0, log10_m_star, phi_star, alpha) == 0.0
        assert sv.schechter_dn_dlog10m(log10_m_star + 500.0, log10_m_star, phi_star, alpha) == 0.0

    @pytest.mark.parametrize("delta", [-2.0, -0.5, 0.0, 0.5, 1.5])
    def test_schechter_dn_dlog10m_jacobian_parity_with_dn_dl(self, delta: float) -> None:
        log10_m_star = 10.8
        log10_m = log10_m_star + delta
        m_star = math.pow(10.0, log10_m_star)
        mass = math.pow(10.0, log10_m)
        phi_star = 2.5e-3
        alpha = -1.35

        dn_dlog10m = sv.schechter_dn_dlog10m(log10_m, log10_m_star, phi_star, alpha)
        dn_dm = sv.schechter_dn_dl(mass, m_star, phi_star, alpha)
        assert math.isclose(dn_dlog10m, math.log(10.0) * mass * dn_dm, rel_tol=1.0e-13)

    def test_schechter_dn_dlog10m_extremely_low_mass(self) -> None:
        assert sv.schechter_dn_dlog10m(-400.0, 10.5, 1.0e-3, -0.2) == 0.0
        assert math.isclose(
            sv.schechter_dn_dlog10m(-400.0, 10.5, 1.0e-3, -1.0),
            math.log(10.0) * 1.0e-3,
            rel_tol=1.0e-14,
        )


class TestCosmicVarianceDriver10:
    """Tests for cosmic_variance_approx_driver10."""

    def test_reference_volume_and_scaling(self) -> None:
        cv_ref = sv.cosmic_variance_approx_driver10(1.0e6)
        assert math.isclose(cv_ref, sv.DRIVER10_REF_CV, rel_tol=1.0e-15)

        cv_10x_vol = sv.cosmic_variance_approx_driver10(1.0e7)
        assert math.isclose(cv_10x_vol / cv_ref, math.pow(10.0, -0.32), rel_tol=1.0e-14)
        assert cv_10x_vol < cv_ref

        cv_4fields = sv.cosmic_variance_approx_driver10(1.0e6, n_fields=4)
        assert math.isclose(cv_4fields, 0.5 * cv_ref, rel_tol=1.0e-15)

        cv_9fields = sv.cosmic_variance_approx_driver10(2.5e5, n_fields=9)
        cv_1field = sv.cosmic_variance_approx_driver10(2.5e5, n_fields=1)
        assert math.isclose(cv_9fields, cv_1field / 3.0, rel_tol=1.0e-14)


class TestValidationGuards:
    """Strict boolean, non-finite, type, sign, and domain validation guards."""

    @pytest.mark.parametrize(
        "bad_val",
        [True, False, _FakeNumpyBool(), float("nan"), float("inf"), float("-inf"), "1.0", None],
    )
    def test_rejects_bad_numeric_inputs(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            sv.differential_comoving_volume_mpc3_sr(bad_val)
        with pytest.raises(ValueError):
            sv.survey_comoving_volume_mpc3(bad_val, 1.0, 10.0)
        with pytest.raises(ValueError):
            sv.survey_comoving_volume_mpc3(0.1, bad_val, 10.0)
        with pytest.raises(ValueError):
            sv.survey_comoving_volume_mpc3(0.1, 1.0, bad_val)
        with pytest.raises(ValueError):
            sv.schechter_dn_dl(bad_val, 1.0, 1.0, -1.0)
        with pytest.raises(ValueError):
            sv.schechter_dn_dl(1.0, bad_val, 1.0, -1.0)
        with pytest.raises(ValueError):
            sv.schechter_dn_dl(1.0, 1.0, bad_val, -1.0)
        with pytest.raises(ValueError):
            sv.schechter_dn_dl(1.0, 1.0, 1.0, bad_val)
        with pytest.raises(ValueError):
            sv.schechter_dn_dmag(bad_val, -20.0, 1.0e-2, -1.2)
        with pytest.raises(ValueError):
            sv.schechter_dn_dmag(-20.0, bad_val, 1.0e-2, -1.2)
        with pytest.raises(ValueError):
            sv.schechter_dn_dmag(-20.0, -20.0, bad_val, -1.2)
        with pytest.raises(ValueError):
            sv.schechter_dn_dmag(-20.0, -20.0, 1.0e-2, bad_val)
        with pytest.raises(ValueError):
            sv.schechter_dn_dlog10m(bad_val, 10.5, 1.0e-3, -1.1)
        with pytest.raises(ValueError):
            sv.schechter_dn_dlog10m(10.5, bad_val, 1.0e-3, -1.1)
        with pytest.raises(ValueError):
            sv.schechter_dn_dlog10m(10.5, 10.5, bad_val, -1.1)
        with pytest.raises(ValueError):
            sv.schechter_dn_dlog10m(10.5, 10.5, 1.0e-3, bad_val)
        with pytest.raises(ValueError):
            sv.cosmic_variance_approx_driver10(bad_val)

    def test_cosmology_and_volume_domain_guards(self) -> None:
        with pytest.raises(ValueError, match="non-negative"):
            sv.differential_comoving_volume_mpc3_sr(-0.1)
        with pytest.raises(ValueError, match="strictly positive"):
            sv.differential_comoving_volume_mpc3_sr(0.5, h0_kms_mpc=0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sv.differential_comoving_volume_mpc3_sr(0.5, h0_kms_mpc=-70.0)
        with pytest.raises(ValueError, match="non-negative"):
            sv.differential_comoving_volume_mpc3_sr(0.5, omega_m=-0.1, omega_lambda=1.1)
        with pytest.raises(ValueError, match="flat Lambda-CDM"):
            sv.differential_comoving_volume_mpc3_sr(0.5, omega_m=0.3, omega_lambda=0.5)

        with pytest.raises(ValueError, match="z_max must be >= z_min"):
            sv.survey_comoving_volume_mpc3(1.5, 0.5, 100.0)
        with pytest.raises(ValueError, match="non-negative"):
            sv.survey_comoving_volume_mpc3(-0.1, 0.5, 100.0)
        with pytest.raises(ValueError, match="non-negative"):
            sv.survey_comoving_volume_mpc3(0.1, 0.5, -1.0)
        with pytest.raises(ValueError, match="exceed full sky"):
            sv.survey_comoving_volume_mpc3(0.1, 0.5, 42000.0)

    def test_schechter_and_cv_sign_and_int_guards(self) -> None:
        with pytest.raises(ValueError, match="strictly positive"):
            sv.schechter_dn_dl(0.0, 1.0, 1.0, -1.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sv.schechter_dn_dl(-1.0, 1.0, 1.0, -1.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sv.schechter_dn_dl(1.0, 0.0, 1.0, -1.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sv.schechter_dn_dl(1.0, 1.0, 0.0, -1.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sv.schechter_dn_dmag(-20.0, -20.0, 0.0, -1.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sv.schechter_dn_dlog10m(10.5, 10.5, -1.0e-3, -1.0)

        with pytest.raises(ValueError, match="strictly positive"):
            sv.cosmic_variance_approx_driver10(0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            sv.cosmic_variance_approx_driver10(-1.0e6)

        for bad_n in (0, -1, 1.5, 2.0, True, False, _FakeNumpyBool(), "2", None):
            with pytest.raises(ValueError):
                sv.cosmic_variance_approx_driver10(1.0e6, n_fields=bad_n)  # type: ignore[arg-type]
