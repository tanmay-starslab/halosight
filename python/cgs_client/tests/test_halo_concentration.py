"""Unit tests for cgs_client.halo_concentration."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import halo_concentration as hc


class _FakeNumpyBool:
    """Minimal stand-in with __name__ == 'bool_' to test bool-like rejection."""


_FakeNumpyBool.__name__ = "bool_"


class TestDuttonMaccio14C200c:
    """Tests for dutton_maccio14_c200c."""

    def test_milky_way_vs_cluster_z0_values_and_ordering(self) -> None:
        c_mw = hc.dutton_maccio14_c200c(1.0e12, redshift=0.0)
        c_cluster = hc.dutton_maccio14_c200c(1.0e15, redshift=0.0)
        assert 8.0 < c_mw < 9.0
        assert 4.0 < c_cluster < 5.0
        assert c_mw > c_cluster

    def test_exact_formula_z0_and_higher_z(self) -> None:
        for z in (0.0, 0.5, 1.0, 2.0, 4.0):
            b_z = -0.101 + 0.026 * z
            a_z = 0.520 + (0.905 - 0.520) * math.exp(-0.617 * math.pow(z, 1.21))
            for m_msun in (1.0e11, 1.0e12, 5.0e13, 1.0e15):
                expected = math.pow(
                    10.0,
                    a_z + b_z * math.log10(m_msun * hc.DEFAULT_H / 1.0e12),
                )
                got = hc.dutton_maccio14_c200c(m_msun, redshift=z)
                assert math.isclose(got, expected, rel_tol=1.0e-14)

    def test_pivot_mass_equals_ten_to_a_of_z(self) -> None:
        h = 0.70
        pivot_mass = 1.0e12 / h
        assert math.isclose(
            hc.dutton_maccio14_c200c(pivot_mass, redshift=0.0, h=h),
            math.pow(10.0, 0.905),
            rel_tol=1.0e-14,
        )
        z = 1.5
        a_z = 0.520 + (0.905 - 0.520) * math.exp(-0.617 * math.pow(z, 1.21))
        assert math.isclose(
            hc.dutton_maccio14_c200c(pivot_mass, redshift=z, h=h),
            math.pow(10.0, a_z),
            rel_tol=1.0e-14,
        )

    def test_monotonic_decrease_with_mass_at_z0(self) -> None:
        masses = [1.0e10, 1.0e11, 1.0e12, 1.0e13, 1.0e14, 1.0e15]
        concs = [hc.dutton_maccio14_c200c(m, redshift=0.0) for m in masses]
        for i in range(len(masses) - 1):
            assert concs[i] > concs[i + 1] > 0.0

    def test_monotonic_decrease_with_redshift_at_mw_mass(self) -> None:
        redshifts = [0.0, 0.25, 0.5, 1.0, 2.0, 3.0]
        concs = [hc.dutton_maccio14_c200c(1.0e12, redshift=z) for z in redshifts]
        for i in range(len(redshifts) - 1):
            assert concs[i] > concs[i + 1] > 0.0

    def test_large_z_exp_underflow_and_overflow_guard(self) -> None:
        # At pivot mass (log10_m_norm == 0), even huge z has log10_c == 0.520 cleanly.
        pivot_mass = 1.0e12 / hc.DEFAULT_H
        assert math.isclose(
            hc.dutton_maccio14_c200c(pivot_mass, redshift=1.0e6),
            math.pow(10.0, 0.520),
            rel_tol=1.0e-14,
        )
        # Huge positive log10_c should raise ValueError instead of OverflowError.
        with pytest.raises(ValueError, match="overflowed"):
            hc.dutton_maccio14_c200c(1.0e15, redshift=1.0e5)


class TestBryanNorman98DeltaVir:
    """Tests for bryan_norman98_delta_vir."""

    def test_planck18_z0_value(self) -> None:
        delta_0 = hc.bryan_norman98_delta_vir(0.0)
        assert math.isclose(delta_0, 102.65433662, rel_tol=1.0e-6)
        assert 102.0 < delta_0 < 103.5

    def test_high_z_asymptote_and_extreme_z_no_overflow(self) -> None:
        eds = 18.0 * math.pi * math.pi
        assert math.isclose(hc.BRYAN_NORMAN_EDS_DELTA_VIR, eds, rel_tol=1.0e-15)
        assert math.isclose(hc.bryan_norman98_delta_vir(100.0), eds, rel_tol=1.0e-5)
        assert math.isclose(hc.bryan_norman98_delta_vir(1000.0), eds, rel_tol=1.0e-8)
        assert hc.bryan_norman98_delta_vir(1.0e120) == eds

    def test_monotonic_increase_with_redshift(self) -> None:
        redshifts = [0.0, 0.2, 0.5, 1.0, 2.0, 5.0, 20.0, 100.0]
        deltas = [hc.bryan_norman98_delta_vir(z) for z in redshifts]
        for i in range(len(redshifts) - 1):
            assert deltas[i] < deltas[i + 1] <= hc.BRYAN_NORMAN_EDS_DELTA_VIR

    @pytest.mark.parametrize("z", [0.0, 0.5, 2.0, 10.0, 1000.0])
    def test_einstein_de_sitter_exact_identity(self, z: float) -> None:
        assert (
            hc.bryan_norman98_delta_vir(z, omega_m0=1.0, omega_lambda0=0.0)
            == hc.BRYAN_NORMAN_EDS_DELTA_VIR
        )

    def test_non_flat_cosmology_rejected(self) -> None:
        with pytest.raises(ValueError, match="flat Lambda-CDM"):
            hc.bryan_norman98_delta_vir(0.0, omega_m0=0.3, omega_lambda0=0.5)
        with pytest.raises(ValueError, match="flat Lambda-CDM"):
            hc.bryan_norman98_delta_vir(0.0, omega_m0=0.5, omega_lambda0=0.6)


class TestMore15SplashbackRadiusRatio:
    """Tests for more15_splashback_radius_ratio."""

    def test_exact_formula_values(self) -> None:
        for om_z in (0.3111, 0.5, 1.0):
            for gamma in (0.0, 0.5, 1.5, 3.0, 6.0):
                expected = 0.54 * (1.0 + 0.53 * om_z) * (1.0 + 1.36 * math.exp(-gamma / 3.04))
                got = hc.more15_splashback_radius_ratio(gamma, omega_m_z=om_z)
                assert math.isclose(got, expected, rel_tol=1.0e-14)

    def test_strict_monotonic_decrease_with_accretion_rate(self) -> None:
        gammas = [0.0, 0.25, 0.5, 1.0, 2.0, 4.0, 8.0, 15.0]
        ratios = [hc.more15_splashback_radius_ratio(g) for g in gammas]
        for i in range(len(gammas) - 1):
            assert ratios[i] > ratios[i + 1] > 0.0

    def test_monotonic_increase_with_omega_m_z(self) -> None:
        oms = [0.1, 0.3111, 0.5, 0.8, 1.0]
        ratios = [hc.more15_splashback_radius_ratio(2.0, omega_m_z=om) for om in oms]
        for i in range(len(oms) - 1):
            assert ratios[i] < ratios[i + 1]

    def test_high_gamma_asymptote(self) -> None:
        asymptote = 0.54 * (1.0 + 0.53 * hc.DEFAULT_OMEGA_M0)
        assert math.isclose(
            hc.more15_splashback_radius_ratio(1.0e6),
            asymptote,
            rel_tol=1.0e-14,
        )


class TestBullock01SpinParameter:
    """Tests for bullock01_spin_parameter."""

    def test_typical_milky_way_halo_spin(self) -> None:
        # R_vir = 260 kpc, V_vir = 150 km/s, j = 1930 kpc km/s -> lambda' ~ 0.035
        lam = hc.bullock01_spin_parameter(1930.0, 260.0, 150.0)
        expected = 1930.0 / (math.sqrt(2.0) * 150.0 * 260.0)
        assert math.isclose(lam, expected, rel_tol=1.0e-14)
        assert 0.03 < lam < 0.04

    def test_zero_angular_momentum_returns_zero(self) -> None:
        assert hc.bullock01_spin_parameter(0.0, 200.0, 150.0) == 0.0

    def test_exact_linear_and_inverse_scalings(self) -> None:
        base = hc.bullock01_spin_parameter(1000.0, 200.0, 150.0)
        assert math.isclose(hc.bullock01_spin_parameter(2000.0, 200.0, 150.0), 2.0 * base)
        assert math.isclose(hc.bullock01_spin_parameter(1000.0, 400.0, 150.0), 0.5 * base)
        assert math.isclose(hc.bullock01_spin_parameter(1000.0, 200.0, 300.0), 0.5 * base)


class TestNfwScaleRadiusKpc:
    """Tests for nfw_scale_radius_kpc."""

    def test_exact_ratio_and_composition_with_dm14(self) -> None:
        assert math.isclose(hc.nfw_scale_radius_kpc(210.0, 10.0), 21.0, rel_tol=1.0e-15)
        c_mw = hc.dutton_maccio14_c200c(1.0e12, redshift=0.0)
        r_s = hc.nfw_scale_radius_kpc(210.0, c_mw)
        assert 23.0 < r_s < 27.0
        assert math.isclose(r_s * c_mw, 210.0, rel_tol=1.0e-14)


class TestInputValidationGuards:
    """Strict boolean, type, non-finite, and domain guards across all public functions."""

    @pytest.mark.parametrize(
        "bad",
        [True, False, _FakeNumpyBool(), None, "1.0", 1 + 2j, math.nan, math.inf, -math.inf],
    )
    def test_rejects_bad_types_and_non_finite(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            hc.dutton_maccio14_c200c(bad)
        with pytest.raises(ValueError):
            hc.dutton_maccio14_c200c(1.0e12, redshift=bad)
        with pytest.raises(ValueError):
            hc.dutton_maccio14_c200c(1.0e12, h=bad)

        with pytest.raises(ValueError):
            hc.bryan_norman98_delta_vir(bad)
        with pytest.raises(ValueError):
            hc.bryan_norman98_delta_vir(0.0, omega_m0=bad, omega_lambda0=0.6889)
        with pytest.raises(ValueError):
            hc.bryan_norman98_delta_vir(0.0, omega_m0=0.3111, omega_lambda0=bad)

        with pytest.raises(ValueError):
            hc.more15_splashback_radius_ratio(bad)
        with pytest.raises(ValueError):
            hc.more15_splashback_radius_ratio(1.0, omega_m_z=bad)

        with pytest.raises(ValueError):
            hc.bullock01_spin_parameter(bad, 200.0, 150.0)
        with pytest.raises(ValueError):
            hc.bullock01_spin_parameter(1000.0, bad, 150.0)
        with pytest.raises(ValueError):
            hc.bullock01_spin_parameter(1000.0, 200.0, bad)

        with pytest.raises(ValueError):
            hc.nfw_scale_radius_kpc(bad, 8.0)
        with pytest.raises(ValueError):
            hc.nfw_scale_radius_kpc(200.0, bad)

    def test_domain_sign_and_range_guards(self) -> None:
        # dutton_maccio14_c200c
        with pytest.raises(ValueError, match="strictly positive"):
            hc.dutton_maccio14_c200c(0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.dutton_maccio14_c200c(-1.0e12)
        with pytest.raises(ValueError, match="non-negative"):
            hc.dutton_maccio14_c200c(1.0e12, redshift=-0.01)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.dutton_maccio14_c200c(1.0e12, h=0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.dutton_maccio14_c200c(1.0e12, h=-0.7)

        # bryan_norman98_delta_vir
        with pytest.raises(ValueError, match="non-negative"):
            hc.bryan_norman98_delta_vir(-0.1)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.bryan_norman98_delta_vir(0.0, omega_m0=0.0, omega_lambda0=1.0)
        with pytest.raises(ValueError, match="non-negative"):
            hc.bryan_norman98_delta_vir(0.0, omega_m0=1.0, omega_lambda0=-0.1)

        # more15_splashback_radius_ratio
        with pytest.raises(ValueError, match="non-negative"):
            hc.more15_splashback_radius_ratio(-0.01)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.more15_splashback_radius_ratio(1.0, omega_m_z=0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.more15_splashback_radius_ratio(1.0, omega_m_z=-0.3)
        with pytest.raises(ValueError, match="in \\(0, 1\\]"):
            hc.more15_splashback_radius_ratio(1.0, omega_m_z=1.01)

        # bullock01_spin_parameter
        with pytest.raises(ValueError, match="non-negative"):
            hc.bullock01_spin_parameter(-1.0, 200.0, 150.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.bullock01_spin_parameter(1000.0, 0.0, 150.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.bullock01_spin_parameter(1000.0, -200.0, 150.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.bullock01_spin_parameter(1000.0, 200.0, 0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.bullock01_spin_parameter(1000.0, 200.0, -150.0)

        # nfw_scale_radius_kpc
        with pytest.raises(ValueError, match="strictly positive"):
            hc.nfw_scale_radius_kpc(0.0, 8.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.nfw_scale_radius_kpc(-100.0, 8.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.nfw_scale_radius_kpc(200.0, 0.0)
        with pytest.raises(ValueError, match="strictly positive"):
            hc.nfw_scale_radius_kpc(200.0, -8.0)

    def test_all_exports_present(self) -> None:
        for name in hc.__all__:
            assert hasattr(hc, name)
