"""Unit tests for pure-Python galaxy rotation curves, BTFR, and Oort constants."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import cosmology_utils, galaxy_rotation
from cgs_client.galaxy_rotation import (
    DEFAULT_BTFR_A,
    DEFAULT_BTFR_SLOPE,
    G_KPC_KMS2_MSUN,
    GalaxyMassModel,
    RotationCurvePoint,
    baryonic_tully_fisher_mass_msun,
    baryonic_tully_fisher_vflat_kms,
    evaluate_rotation_curve,
    freeman70_disk_velocity_kms,
    hernquist_circular_velocity_kms,
    nfw_circular_velocity_kms,
    oort_constants_kms_kpc,
    total_circular_velocity_kms,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking ``numpy.bool_`` without requiring NumPy."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Constants & exports
# ---------------------------------------------------------------------------


class TestConstantsAndExports:
    def test_gravitational_constant_matches_cosmology_utils(self) -> None:
        assert G_KPC_KMS2_MSUN == pytest.approx(cosmology_utils.G_KPC_KMS2_MSUN, rel=1e-15)

    def test_all_exports_exist(self) -> None:
        for name in galaxy_rotation.__all__:
            assert hasattr(galaxy_rotation, name)


# ---------------------------------------------------------------------------
# Hernquist (1990) bulge
# ---------------------------------------------------------------------------


class TestHernquistBulge:
    def test_origin_returns_zero(self) -> None:
        assert hernquist_circular_velocity_kms(0.0, 1.0e10, 0.7) == 0.0

    def test_exact_peak_at_scale_radius(self) -> None:
        m_bulge = 1.5e10
        a_scale = 0.8
        v_peak = hernquist_circular_velocity_kms(a_scale, m_bulge, a_scale)
        expected_peak = 0.5 * math.sqrt(G_KPC_KMS2_MSUN * m_bulge / a_scale)
        assert v_peak == pytest.approx(expected_peak, rel=1e-15)

        # Verify strict local maximum at r = a
        v_left = hernquist_circular_velocity_kms(a_scale * 0.999, m_bulge, a_scale)
        v_right = hernquist_circular_velocity_kms(a_scale * 1.001, m_bulge, a_scale)
        assert v_left < v_peak
        assert v_right < v_peak

    def test_small_radius_and_keplerian_limits(self) -> None:
        m_bulge = 2.0e10
        a_scale = 1.0

        # Small-r limit: v_c(r) ~ sqrt(G M_b r) / a
        r_small = 1.0e-5
        v_small = hernquist_circular_velocity_kms(r_small, m_bulge, a_scale)
        expected_small = math.sqrt(G_KPC_KMS2_MSUN * m_bulge * r_small) / a_scale
        assert v_small == pytest.approx(expected_small, rel=1e-4)

        # Far-field Keplerian limit: v_c(r) -> sqrt(G M_b / r)
        r_far = 1.0e5
        v_far = hernquist_circular_velocity_kms(r_far, m_bulge, a_scale)
        expected_kepler = math.sqrt(G_KPC_KMS2_MSUN * m_bulge / r_far)
        assert v_far == pytest.approx(expected_kepler, rel=1e-4)

    def test_mass_scaling(self) -> None:
        v1 = hernquist_circular_velocity_kms(2.5, 1.0e10, 0.6)
        v4 = hernquist_circular_velocity_kms(2.5, 4.0e10, 0.6)
        assert v4 == pytest.approx(2.0 * v1, rel=1e-15)

    @pytest.mark.parametrize("bad_r", [-0.1, math.nan, math.inf, -math.inf, True, _FakeNumpyBool(1), "1.0"])
    def test_invalid_radius_raises(self, bad_r: Any) -> None:
        with pytest.raises(ValueError):
            hernquist_circular_velocity_kms(bad_r, 1.0e10, 0.7)

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, False, _FakeNumpyBool(1)])
    def test_invalid_mass_or_scale_raises(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            hernquist_circular_velocity_kms(1.0, bad_val, 0.7)
        with pytest.raises(ValueError):
            hernquist_circular_velocity_kms(1.0, 1.0e10, bad_val)


# ---------------------------------------------------------------------------
# NFW (1996) dark-matter halo
# ---------------------------------------------------------------------------


class TestNFWHalo:
    def test_origin_returns_zero(self) -> None:
        assert nfw_circular_velocity_kms(0.0, 1.0e12, 210.0, 12.0) == 0.0

    @pytest.mark.parametrize("c200", [4.0, 8.5, 12.0, 20.0])
    def test_exact_virial_velocity_at_r200(self, c200: float) -> None:
        m200 = 1.2e12
        r200 = 220.0
        v_vir = nfw_circular_velocity_kms(r200, m200, r200, c200)
        expected = math.sqrt(G_KPC_KMS2_MSUN * m200 / r200)
        assert v_vir == pytest.approx(expected, rel=1e-15)

    def test_peak_near_x_2_1626(self) -> None:
        m200 = 1.0e12
        r200 = 200.0
        c200 = 10.0
        r_s = r200 / c200
        x_max = 2.162581587
        r_max = x_max * r_s

        v_peak = nfw_circular_velocity_kms(r_max, m200, r200, c200)
        v_left = nfw_circular_velocity_kms(r_max * 0.999, m200, r200, c200)
        v_right = nfw_circular_velocity_kms(r_max * 1.001, m200, r200, c200)
        assert v_left < v_peak
        assert v_right < v_peak

        # Analytic v_max / v_200 ratio for NFW profile
        v200 = math.sqrt(G_KPC_KMS2_MSUN * m200 / r200)
        f_c = math.log1p(c200) - c200 / (1.0 + c200)
        expected_ratio = 0.46499096 * math.sqrt(c200 / f_c)
        assert v_peak / v200 == pytest.approx(expected_ratio, rel=1e-6)

    def test_small_x_precision_and_continuity(self) -> None:
        m200 = 1.0e12
        r200 = 200.0
        c200 = 10.0
        r_s = r200 / c200

        # Continuity across x = 1e-4 threshold
        r_below = 0.9999e-4 * r_s
        r_above = 1.0001e-4 * r_s
        v_below = nfw_circular_velocity_kms(r_below, m200, r200, c200)
        v_above = nfw_circular_velocity_kms(r_above, m200, r200, c200)
        assert v_below == pytest.approx(v_above, rel=2e-4)

        # Very small x: f(x) ~ x^2 / 2 => v_c(r) ~ sqrt(G M200 c^2 r / (2 r200^2 f(c)))
        r_tiny = 1.0e-8 * r_s
        v_tiny = nfw_circular_velocity_kms(r_tiny, m200, r200, c200)
        f_c = math.log1p(c200) - c200 / (1.0 + c200)
        expected_tiny = math.sqrt(G_KPC_KMS2_MSUN * m200 * c200 * c200 * r_tiny / (2.0 * r200 * r200 * f_c))
        assert v_tiny == pytest.approx(expected_tiny, rel=1e-7)

    @pytest.mark.parametrize("bad_r", [-1.0, math.nan, math.inf, True, _FakeNumpyBool(0)])
    def test_invalid_radius_raises(self, bad_r: Any) -> None:
        with pytest.raises(ValueError):
            nfw_circular_velocity_kms(bad_r, 1.0e12, 200.0, 10.0)

    @pytest.mark.parametrize("bad_val", [0.0, -5.0, math.nan, math.inf, True, _FakeNumpyBool(1)])
    def test_invalid_halo_params_raise(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            nfw_circular_velocity_kms(8.0, bad_val, 200.0, 10.0)
        with pytest.raises(ValueError):
            nfw_circular_velocity_kms(8.0, 1.0e12, bad_val, 10.0)
        with pytest.raises(ValueError):
            nfw_circular_velocity_kms(8.0, 1.0e12, 200.0, bad_val)


# ---------------------------------------------------------------------------
# Freeman (1970) exponential disk
# ---------------------------------------------------------------------------


class TestFreemanDisk:
    def test_origin_returns_zero(self) -> None:
        assert freeman70_disk_velocity_kms(0.0, 5.0e10, 3.0) == 0.0

    def test_peak_at_2_15_rd(self) -> None:
        m_disk = 5.0e10
        r_d = 3.0
        r_peak = 2.150054 * r_d
        v_peak = freeman70_disk_velocity_kms(r_peak, m_disk, r_d)

        # Exact Freeman (1970) peak: v_max = 0.62212973 * sqrt(G M_d / R_d) at r = 2.150054 R_d
        v_scale = math.sqrt(G_KPC_KMS2_MSUN * m_disk / r_d)
        assert v_peak / v_scale == pytest.approx(0.62212973, rel=1e-6)

        # Confirm strict local maximum near 2.15 R_d
        v_left = freeman70_disk_velocity_kms(2.10 * r_d, m_disk, r_d)
        v_right = freeman70_disk_velocity_kms(2.20 * r_d, m_disk, r_d)
        assert v_left < v_peak
        assert v_right < v_peak

    @pytest.mark.parametrize("y_boundary", [2.0, 3.75, 10.0])
    def test_continuity_across_piecewise_boundaries(self, y_boundary: float) -> None:
        m_disk = 6.0e10
        r_d = 2.5
        r_below = 2.0 * r_d * (y_boundary - 1.0e-5)
        r_above = 2.0 * r_d * (y_boundary + 1.0e-5)
        v_below = freeman70_disk_velocity_kms(r_below, m_disk, r_d)
        v_above = freeman70_disk_velocity_kms(r_above, m_disk, r_d)
        assert v_below == pytest.approx(v_above, rel=2e-5)

    @pytest.mark.parametrize("r_over_rd", [50.0, 200.0, 1.0e4, 1.0e8])
    def test_large_radius_keplerian_asymptote_no_overflow(self, r_over_rd: float) -> None:
        m_disk = 5.0e10
        r_d = 3.0
        r = r_over_rd * r_d
        v_disk = freeman70_disk_velocity_kms(r, m_disk, r_d)
        v_kepler = math.sqrt(G_KPC_KMS2_MSUN * m_disk / r)
        assert math.isfinite(v_disk)
        # Leading correction to v^2 is +9 / (2 (r/Rd)^2) -> rel diff ~ 2.25 / (r/Rd)^2
        tol = max(1e-6, 5.0 / (r_over_rd * r_over_rd))
        assert v_disk == pytest.approx(v_kepler, rel=tol)

    def test_very_small_radius_is_finite_and_non_negative(self) -> None:
        v_tiny = freeman70_disk_velocity_kms(1.0e-6, 5.0e10, 3.0)
        assert math.isfinite(v_tiny)
        assert v_tiny > 0.0

        v_subnormal = freeman70_disk_velocity_kms(1.0e-200, 5.0e10, 3.0)
        assert v_subnormal == 0.0

    @pytest.mark.parametrize("bad_r", [-0.5, math.nan, math.inf, False, _FakeNumpyBool(1)])
    def test_invalid_radius_raises(self, bad_r: Any) -> None:
        with pytest.raises(ValueError):
            freeman70_disk_velocity_kms(bad_r, 5.0e10, 3.0)

    @pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, True, _FakeNumpyBool(1)])
    def test_invalid_mass_or_scale_raises(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            freeman70_disk_velocity_kms(5.0, bad_val, 3.0)
        with pytest.raises(ValueError):
            freeman70_disk_velocity_kms(5.0, 5.0e10, bad_val)


# ---------------------------------------------------------------------------
# Quadrature combination & multi-component model dataclasses
# ---------------------------------------------------------------------------


class TestTotalVelocityAndMassModel:
    def test_pythagorean_quadrature(self) -> None:
        assert total_circular_velocity_kms(3.0, 4.0, 0.0) == pytest.approx(5.0, rel=1e-15)
        assert total_circular_velocity_kms(2.0, 3.0, 6.0) == pytest.approx(7.0, rel=1e-15)
        assert total_circular_velocity_kms(0.0, 0.0, 0.0) == 0.0

    def test_hypot_overflow_safety(self) -> None:
        v_tot = total_circular_velocity_kms(3.0e200, 4.0e200, 0.0)
        assert v_tot == pytest.approx(5.0e200, rel=1e-15)

    @pytest.mark.parametrize("bad_v", [-1.0, math.nan, math.inf, True, _FakeNumpyBool(1)])
    def test_total_velocity_validation(self, bad_v: Any) -> None:
        with pytest.raises(ValueError):
            total_circular_velocity_kms(bad_v, 100.0, 100.0)
        with pytest.raises(ValueError):
            total_circular_velocity_kms(100.0, bad_v, 100.0)
        with pytest.raises(ValueError):
            total_circular_velocity_kms(100.0, 100.0, bad_v)

    def test_milky_way_mass_model_evaluation(self) -> None:
        mw = GalaxyMassModel(
            m_disk_msun=5.0e10,
            r_d_kpc=2.9,
            m_bulge_msun=1.2e10,
            a_bulge_kpc=0.6,
            m200_msun=1.0e12,
            r200_kpc=210.0,
            c200=12.0,
        )
        pt = mw.velocity_at(8.2)
        assert pt == evaluate_rotation_curve(8.2, mw)
        assert isinstance(pt, RotationCurvePoint)
        assert 200.0 < pt.v_total_kms < 260.0
        assert pt.v_total_kms == pytest.approx(
            total_circular_velocity_kms(pt.v_disk_kms, pt.v_bulge_kms, pt.v_halo_kms),
            rel=1e-15,
        )

        pt0 = mw.velocity_at(0.0)
        assert pt0 == RotationCurvePoint(0.0, 0.0, 0.0, 0.0, 0.0)

    def test_dataclasses_are_frozen_and_validated(self) -> None:
        mw = GalaxyMassModel(5.0e10, 3.0, 1.0e10, 0.6, 1.0e12, 210.0, 12.0)
        with pytest.raises(FrozenInstanceError):
            mw.c200 = 15.0  # type: ignore[misc]

        pt = mw.velocity_at(8.0)
        with pytest.raises(FrozenInstanceError):
            pt.v_total_kms = 0.0  # type: ignore[misc]

        with pytest.raises(ValueError):
            GalaxyMassModel(-1.0, 3.0, 1.0e10, 0.6, 1.0e12, 210.0, 12.0)
        with pytest.raises(ValueError):
            RotationCurvePoint(-1.0, 0.0, 0.0, 0.0, 0.0)
        with pytest.raises(TypeError):
            evaluate_rotation_curve(8.0, "not-a-model")  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Baryonic Tully-Fisher Relation (McGaugh et al. 2000; Lelli et al. 2019)
# ---------------------------------------------------------------------------


class TestBaryonicTullyFisher:
    @pytest.mark.parametrize("v_flat", [30.0, 100.0, 220.0, 350.0])
    def test_exact_round_trip_default_params(self, v_flat: float) -> None:
        m_bar = baryonic_tully_fisher_mass_msun(v_flat)
        v_recovered = baryonic_tully_fisher_vflat_kms(m_bar)
        assert v_recovered == pytest.approx(v_flat, rel=1e-14)

    def test_exact_round_trip_custom_params(self) -> None:
        m_bar = baryonic_tully_fisher_mass_msun(180.0, a_btfr=47.0, slope=4.0)
        assert m_bar == pytest.approx(47.0 * (180.0**4.0), rel=1e-15)
        v_rec = baryonic_tully_fisher_vflat_kms(m_bar, a_btfr=47.0, slope=4.0)
        assert v_rec == pytest.approx(180.0, rel=1e-14)

    def test_milky_way_scale_and_power_law_scaling(self) -> None:
        m_mw = baryonic_tully_fisher_mass_msun(220.0)
        expected = DEFAULT_BTFR_A * (220.0**DEFAULT_BTFR_SLOPE)
        assert m_mw == pytest.approx(expected, rel=1e-15)
        assert 4.0e10 < m_mw < 7.0e10

        m_double = baryonic_tully_fisher_mass_msun(440.0)
        assert m_double / m_mw == pytest.approx(2.0**DEFAULT_BTFR_SLOPE, rel=1e-14)

    @pytest.mark.parametrize("bad_val", [0.0, -10.0, math.nan, math.inf, True, _FakeNumpyBool(1)])
    def test_btfr_validation(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            baryonic_tully_fisher_mass_msun(bad_val)
        with pytest.raises(ValueError):
            baryonic_tully_fisher_mass_msun(200.0, a_btfr=bad_val)
        with pytest.raises(ValueError):
            baryonic_tully_fisher_mass_msun(200.0, slope=bad_val)
        with pytest.raises(ValueError):
            baryonic_tully_fisher_vflat_kms(bad_val)
        with pytest.raises(ValueError):
            baryonic_tully_fisher_vflat_kms(1.0e10, a_btfr=bad_val)
        with pytest.raises(ValueError):
            baryonic_tully_fisher_vflat_kms(1.0e10, slope=bad_val)


# ---------------------------------------------------------------------------
# Oort constants and epicyclic frequency (Binney & Tremaine 2008)
# ---------------------------------------------------------------------------


class TestOortConstants:
    def test_flat_rotation_curve(self) -> None:
        v_c = 220.0
        r = 8.0
        omega = v_c / r
        a, b, kappa = oort_constants_kms_kpc(v_c, r, 0.0)
        assert a == pytest.approx(0.5 * omega, rel=1e-15)
        assert b == pytest.approx(-0.5 * omega, rel=1e-15)
        assert kappa == pytest.approx(math.sqrt(2.0) * omega, rel=1e-15)

    def test_keplerian_rotation_curve(self) -> None:
        v_c = 200.0
        r = 10.0
        omega = v_c / r
        dv_dr = -0.5 * omega
        a, b, kappa = oort_constants_kms_kpc(v_c, r, dv_dr)
        assert a == pytest.approx(0.75 * omega, rel=1e-15)
        assert b == pytest.approx(-0.25 * omega, rel=1e-15)
        assert kappa == pytest.approx(omega, rel=1e-15)

    def test_solid_body_rotation_curve(self) -> None:
        v_c = 120.0
        r = 3.0
        omega = v_c / r
        a, b, kappa = oort_constants_kms_kpc(v_c, r, omega)
        assert a == pytest.approx(0.0, abs=1e-15)
        assert b == pytest.approx(-omega, rel=1e-15)
        assert kappa == pytest.approx(2.0 * omega, rel=1e-15)

    def test_solar_circle_identities(self) -> None:
        v_c = 232.0
        r = 8.2
        dv_dr = -1.7
        a, b, kappa = oort_constants_kms_kpc(v_c, r, dv_dr)
        assert a - b == pytest.approx(v_c / r, rel=1e-15)
        assert -(a + b) == pytest.approx(dv_dr, rel=1e-15)
        assert 14.0 < a < 16.0
        assert -15.0 < b < -12.0
        assert 35.0 < kappa < 42.0

    def test_rayleigh_stability_boundary_and_unstable_rejection(self) -> None:
        v_c = 220.0
        r = 8.0
        omega = v_c / r
        # Marginal stability: dv/dr = -v/r => B = 0, kappa = 0
        a, b, kappa = oort_constants_kms_kpc(v_c, r, -omega)
        assert a == pytest.approx(omega, rel=1e-15)
        assert b == pytest.approx(0.0, abs=1e-15)
        assert kappa == 0.0

        # Rayleigh-unstable: dv/dr < -v/r => kappa^2 < 0
        with pytest.raises(ValueError, match="Rayleigh-unstable"):
            oort_constants_kms_kpc(v_c, r, -1.01 * omega)

    @pytest.mark.parametrize("bad_val", [0.0, -5.0, math.nan, math.inf, True, _FakeNumpyBool(1)])
    def test_oort_validation(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            oort_constants_kms_kpc(bad_val, 8.0, 0.0)
        with pytest.raises(ValueError):
            oort_constants_kms_kpc(220.0, bad_val, 0.0)
        for bad_grad in (math.nan, math.inf, -math.inf, True, _FakeNumpyBool(0)):
            with pytest.raises(ValueError):
                oort_constants_kms_kpc(220.0, 8.0, bad_grad)
