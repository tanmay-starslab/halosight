"""Unit tests for cgs_client.kinematics_3d."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import kinematics_3d
from cgs_client.kinematics_3d import (
    DEFAULT_DISK_INTRINSIC_AXIS_RATIO,
    DEFAULT_SIGHTLINE_HALF_LENGTH_KPC,
    azimuthal_angle_from_major_axis_deg,
    disk_inclination_from_axis_ratio_deg,
    normalize_vec3,
    orthonormal_basis_from_normal,
    point_to_line_distance_kpc,
    sightline_endpoints_for_impact_b,
)


def _dot(a: tuple[float, float, float], b: tuple[float, float, float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _cross(
    a: tuple[float, float, float],
    b: tuple[float, float, float],
) -> tuple[float, float, float]:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _norm(v: tuple[float, float, float]) -> float:
    return math.hypot(v[0], v[1], v[2])


def _det3(
    e1: tuple[float, float, float],
    e2: tuple[float, float, float],
    e3: tuple[float, float, float],
) -> float:
    return _dot(_cross(e1, e2), e3)


class TestNormalizeVec3:
    def test_unit_and_scaled_vectors(self) -> None:
        assert normalize_vec3((3.0, 0.0, 0.0)) == pytest.approx((1.0, 0.0, 0.0))
        assert normalize_vec3((0.0, -4.0, 0.0)) == pytest.approx((0.0, -1.0, 0.0))
        assert normalize_vec3((3, 4, 12)) == pytest.approx((3.0 / 13.0, 4.0 / 13.0, 12.0 / 13.0))

    def test_extreme_magnitudes_no_overflow_or_underflow(self) -> None:
        huge = normalize_vec3((1.0e200, 2.0e200, 2.0e200))
        assert huge == pytest.approx((1.0 / 3.0, 2.0 / 3.0, 2.0 / 3.0), rel=1.0e-14)
        assert _norm(huge) == pytest.approx(1.0, abs=1.0e-15)

        overflow_norm = normalize_vec3((1.7e308, 1.7e308, 1.7e308))
        inv_sqrt3 = 1.0 / math.sqrt(3.0)
        assert overflow_norm == pytest.approx((inv_sqrt3, inv_sqrt3, inv_sqrt3), rel=1.0e-14)
        assert _norm(overflow_norm) == pytest.approx(1.0, abs=1.0e-15)

        tiny = normalize_vec3((3.0e-200, 4.0e-200, 0.0))
        assert tiny == pytest.approx((0.6, 0.8, 0.0), rel=1.0e-14)
        assert _norm(tiny) == pytest.approx(1.0, abs=1.0e-15)

        subnormal = normalize_vec3((5.0e-324, 5.0e-324, 5.0e-324))
        assert subnormal == pytest.approx((inv_sqrt3, inv_sqrt3, inv_sqrt3), rel=1.0e-14)
        assert _norm(subnormal) == pytest.approx(1.0, abs=1.0e-15)

    @pytest.mark.parametrize(
        "bad_vec",
        [
            (0.0, 0.0, 0.0),
            (math.nan, 1.0, 0.0),
            (1.0, math.inf, 0.0),
            (1.0, 0.0, -math.inf),
            (True, 0.0, 0.0),
            (0.0, False, 1.0),
            (1.0, 2.0),
            (1.0, 2.0, 3.0, 4.0),
            "123",
            None,
            42,
        ],
    )
    def test_rejects_invalid_inputs(self, bad_vec: Any) -> None:
        with pytest.raises(ValueError):
            normalize_vec3(bad_vec)


class TestOrthonormalBasisFromNormal:
    def test_canonical_z_normal_returns_identity_basis(self) -> None:
        e1, e2, e3 = orthonormal_basis_from_normal((0.0, 0.0, 1.0))
        assert e1 == pytest.approx((1.0, 0.0, 0.0), abs=1.0e-15)
        assert e2 == pytest.approx((0.0, 1.0, 0.0), abs=1.0e-15)
        assert e3 == pytest.approx((0.0, 0.0, 1.0), abs=1.0e-15)

    @pytest.mark.parametrize(
        "normal",
        [
            (1.0, 0.0, 0.0),
            (-1.0, 0.0, 0.0),
            (0.0, 1.0, 0.0),
            (0.0, -1.0, 0.0),
            (0.0, 0.0, 1.0),
            (0.0, 0.0, -1.0),
            (1.0, 1.0, 1.0),
            (-2.5, 3.7, -9.1),
            (1.0e-9, 1.0, 0.0),
            (1.0, 1.0e-9, 1.0e-9),
            (0.0, 1.0e-12, -1.0),
            (123.4, -567.8, 910.11),
            (1.0e150, -2.0e150, 3.0e150),
            (1.7e308, 1.7e308, 1.7e308),
            (5.0e-324, 5.0e-324, 5.0e-324),
        ],
    )
    def test_so3_orthonormality_and_right_handed_determinant(
        self,
        normal: tuple[float, float, float],
    ) -> None:
        e1, e2, e3 = orthonormal_basis_from_normal(normal)
        expected_e3 = normalize_vec3(normal)

        assert e3 == pytest.approx(expected_e3, abs=1.0e-15)
        assert _norm(e1) == pytest.approx(1.0, abs=1.0e-14)
        assert _norm(e2) == pytest.approx(1.0, abs=1.0e-14)
        assert _norm(e3) == pytest.approx(1.0, abs=1.0e-14)

        assert _dot(e1, e2) == pytest.approx(0.0, abs=1.0e-14)
        assert _dot(e2, e3) == pytest.approx(0.0, abs=1.0e-14)
        assert _dot(e3, e1) == pytest.approx(0.0, abs=1.0e-14)

        assert _det3(e1, e2, e3) == pytest.approx(1.0, abs=1.0e-14)
        assert _cross(e1, e2) == pytest.approx(e3, abs=1.0e-14)
        assert _cross(e2, e3) == pytest.approx(e1, abs=1.0e-14)
        assert _cross(e3, e1) == pytest.approx(e2, abs=1.0e-14)

    @pytest.mark.parametrize(
        "bad_normal",
        [
            (0.0, 0.0, 0.0),
            (math.nan, 0.0, 1.0),
            (0.0, math.inf, 1.0),
            (True, 0.0, 0.0),
            (1.0, 2.0),
        ],
    )
    def test_rejects_degenerate_and_invalid_normals(self, bad_normal: Any) -> None:
        with pytest.raises(ValueError):
            orthonormal_basis_from_normal(bad_normal)


class TestSightlineEndpointsAndPointToLineDistance:
    @pytest.mark.parametrize("impact_b", [0.0, 1.25, 35.0, 120.0, 275.5])
    @pytest.mark.parametrize("azimuth_deg", [0.0, 30.0, 45.0, 90.0, 135.0, -60.0, 240.0])
    @pytest.mark.parametrize("inclination_deg", [0.0, 25.0, 45.0, 60.0, 90.0, -30.0, 120.0])
    def test_exact_roundtrip_impact_b_and_segment_length(
        self,
        impact_b: float,
        azimuth_deg: float,
        inclination_deg: float,
    ) -> None:
        half_length = 180.0
        center = (-14.5, 28.25, 73.0)
        p0, p1 = sightline_endpoints_for_impact_b(
            impact_b,
            azimuth_deg=azimuth_deg,
            inclination_deg=inclination_deg,
            half_length_kpc=half_length,
            center_kpc=center,
        )

        # Exact impact parameter round-trip
        measured_b = point_to_line_distance_kpc(center, p0, p1)
        assert measured_b == pytest.approx(impact_b, rel=1.0e-12, abs=1.0e-12)

        # Exact segment length 2 * half_length_kpc
        seg = (p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2])
        assert _norm(seg) == pytest.approx(2.0 * half_length, rel=1.0e-13, abs=1.0e-12)

        # Midpoint is the exact closest approach point
        mid = (0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2]))
        rel_mid = (mid[0] - center[0], mid[1] - center[1], mid[2] - center[2])
        assert _norm(rel_mid) == pytest.approx(impact_b, rel=1.0e-12, abs=1.0e-12)
        assert _dot(rel_mid, seg) == pytest.approx(0.0, abs=1.0e-10)

    def test_face_on_and_edge_on_geometry_conventions(self) -> None:
        # Face-on (i=0), major axis (az=0): offset along +x, ray along +z
        p0, p1 = sightline_endpoints_for_impact_b(50.0, azimuth_deg=0.0, inclination_deg=0.0)
        assert p0 == pytest.approx((50.0, 0.0, -DEFAULT_SIGHTLINE_HALF_LENGTH_KPC), abs=1.0e-12)
        assert p1 == pytest.approx((50.0, 0.0, DEFAULT_SIGHTLINE_HALF_LENGTH_KPC), abs=1.0e-12)

        # Edge-on (i=90), minor/polar axis (az=90): offset along -z, ray along +y
        p0_e, p1_e = sightline_endpoints_for_impact_b(
            40.0,
            azimuth_deg=90.0,
            inclination_deg=90.0,
            half_length_kpc=100.0,
        )
        assert p0_e == pytest.approx((0.0, -100.0, -40.0), abs=1.0e-12)
        assert p1_e == pytest.approx((0.0, 100.0, -40.0), abs=1.0e-12)

    def test_point_to_line_distance_edge_cases(self) -> None:
        # Point on line segment and on its infinite extension -> 0
        assert point_to_line_distance_kpc((5.0, 0.0, 0.0), (0.0, 0.0, 0.0), (10.0, 0.0, 0.0)) == pytest.approx(0.0)
        assert point_to_line_distance_kpc((25.0, 0.0, 0.0), (0.0, 0.0, 0.0), (10.0, 0.0, 0.0)) == pytest.approx(0.0)

        # Perpendicular distance beyond segment endpoints uses infinite line
        assert point_to_line_distance_kpc((25.0, 3.0, 4.0), (0.0, 0.0, 0.0), (10.0, 0.0, 0.0)) == pytest.approx(5.0)

        # Reversing endpoints leaves distance invariant
        d_fwd = point_to_line_distance_kpc((1.0, 2.0, 3.0), (-4.0, 5.0, -6.0), (7.0, -8.0, 9.0))
        d_rev = point_to_line_distance_kpc((1.0, 2.0, 3.0), (7.0, -8.0, 9.0), (-4.0, 5.0, -6.0))
        assert d_fwd == pytest.approx(d_rev, rel=1.0e-14)

    def test_sightline_and_distance_input_guards(self) -> None:
        with pytest.raises(ValueError):
            sightline_endpoints_for_impact_b(-1.0)
        with pytest.raises(ValueError):
            sightline_endpoints_for_impact_b(10.0, half_length_kpc=0.0)
        with pytest.raises(ValueError):
            sightline_endpoints_for_impact_b(10.0, half_length_kpc=-5.0)
        with pytest.raises(ValueError):
            sightline_endpoints_for_impact_b(True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sightline_endpoints_for_impact_b(10.0, azimuth_deg=False)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            sightline_endpoints_for_impact_b(10.0, inclination_deg=math.nan)
        with pytest.raises(ValueError):
            sightline_endpoints_for_impact_b(10.0, center_kpc=(0.0, math.inf, 0.0))
        with pytest.raises(ValueError):
            point_to_line_distance_kpc((0.0, 0.0, 0.0), (1.0, 2.0, 3.0), (1.0, 2.0, 3.0))
        with pytest.raises(ValueError):
            point_to_line_distance_kpc((True, 0.0, 0.0), (0.0, 0.0, 0.0), (1.0, 0.0, 0.0))  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            point_to_line_distance_kpc((0.0, 0.0, 0.0), (0.0, math.nan, 0.0), (1.0, 0.0, 0.0))


class TestAzimuthalAngleFromMajorAxisDeg:
    @pytest.mark.parametrize(
        ("x_sky", "y_sky", "expected_deg"),
        [
            (10.0, 0.0, 0.0),
            (-10.0, 0.0, 0.0),
            (0.0, 10.0, 90.0),
            (0.0, -10.0, 90.0),
            (5.0, 5.0, 45.0),
            (-5.0, 5.0, 45.0),
            (-5.0, -5.0, 45.0),
            (5.0, -5.0, 45.0),
            (math.sqrt(3.0), 1.0, 30.0),
            (-math.sqrt(3.0), -1.0, 30.0),
            (1.0, math.sqrt(3.0), 60.0),
            (-1.0, math.sqrt(3.0), 60.0),
        ],
    )
    def test_quadrant_folding_and_exact_angles(
        self,
        x_sky: float,
        y_sky: float,
        expected_deg: float,
    ) -> None:
        phi = azimuthal_angle_from_major_axis_deg(x_sky, y_sky)
        assert 0.0 <= phi <= 90.0
        assert phi == pytest.approx(expected_deg, abs=1.0e-12)

    @pytest.mark.parametrize(
        ("x_sky", "y_sky"),
        [
            (0.0, 0.0),
            (math.nan, 1.0),
            (1.0, math.inf),
            (-math.inf, 1.0),
            (True, 1.0),
            (1.0, False),
            ("1.0", 2.0),
        ],
    )
    def test_rejects_origin_and_invalid_inputs(self, x_sky: Any, y_sky: Any) -> None:
        with pytest.raises(ValueError):
            azimuthal_angle_from_major_axis_deg(x_sky, y_sky)


class TestDiskInclinationFromAxisRatioDeg:
    def test_boundary_limits_and_analytic_values(self) -> None:
        assert DEFAULT_DISK_INTRINSIC_AXIS_RATIO == pytest.approx(0.2)
        # Face-on limit
        assert disk_inclination_from_axis_ratio_deg(1.0) == 0.0
        assert disk_inclination_from_axis_ratio_deg(1.0, q0=0.0) == 0.0
        assert disk_inclination_from_axis_ratio_deg(1.0, q0=0.35) == 0.0

        # Edge-on clamp for b/a <= q0
        assert disk_inclination_from_axis_ratio_deg(0.2, q0=0.2) == 90.0
        assert disk_inclination_from_axis_ratio_deg(0.1, q0=0.2) == 90.0
        assert disk_inclination_from_axis_ratio_deg(0.0, q0=0.2) == 90.0
        assert disk_inclination_from_axis_ratio_deg(0.0, q0=0.0) == 90.0

        # Thin-disk exact arccos(b/a) limit (q0 = 0)
        assert disk_inclination_from_axis_ratio_deg(0.5, q0=0.0) == pytest.approx(60.0, abs=1.0e-12)

        # Hubble (1926) exact analytic check:
        # b/a = 0.6, q0 = 0.2 -> cos^2(i) = (0.36 - 0.04) / (1 - 0.04) = 1/3
        expected = math.degrees(math.acos(1.0 / math.sqrt(3.0)))
        assert disk_inclination_from_axis_ratio_deg(0.6, q0=0.2) == pytest.approx(expected, abs=1.0e-12)

    def test_monotonic_decrease_from_edge_on_to_face_on(self) -> None:
        ratios = [0.2, 0.3, 0.5, 0.7, 0.9, 1.0]
        incs = [disk_inclination_from_axis_ratio_deg(r, q0=0.2) for r in ratios]
        for prev, curr in zip(incs, incs[1:]):
            assert prev > curr

    @pytest.mark.parametrize(
        ("b_over_a", "q0"),
        [
            (-0.01, 0.2),
            (1.01, 0.2),
            (0.5, -0.1),
            (0.5, 1.0),
            (0.5, 1.2),
            (math.nan, 0.2),
            (0.5, math.inf),
            (True, 0.2),
            (0.5, False),
            ("0.5", 0.2),
        ],
    )
    def test_rejects_out_of_range_and_invalid_inputs(self, b_over_a: Any, q0: Any) -> None:
        with pytest.raises(ValueError):
            disk_inclination_from_axis_ratio_deg(b_over_a, q0=q0)


def test_public_exports() -> None:
    for name in kinematics_3d.__all__:
        assert hasattr(kinematics_3d, name)
